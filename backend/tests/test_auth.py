"""Integration tests for authentication endpoints."""
import pytest
from httpx import AsyncClient


class TestLogin:
    async def test_login_success(self, client: AsyncClient, test_user):
        """Valid credentials return access token and set refresh cookie."""
        response = await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data
        assert data["token_type"] == "bearer"
        assert "expires_in" in data
        assert response.cookies.get("refresh_token") is not None
        assert response.cookies.get("access_token") is not None

    async def test_login_wrong_password(self, client: AsyncClient, test_user):
        """Wrong password returns 401."""
        response = await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "wrong"},
        )
        assert response.status_code == 401

    async def test_login_nonexistent_user(self, client: AsyncClient):
        """Nonexistent user returns 401."""
        response = await client.post(
            "/api/v1/auth/login",
            json={"username": "nonexistent", "password": "pass"},
        )
        assert response.status_code == 401

    async def test_login_inactive_user(self, client: AsyncClient, db_session):
        """Inactive user returns 403."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "inactive"))
        inactive = result.scalar_one_or_none()
        if inactive is None:
            inactive = User(
                username="inactive",
                password_hash=hash_password("pass"),
                role=RoleEnum.OPERATORE,
                is_active=False,
            )
            db_session.add(inactive)
        else:
            inactive.password_hash = hash_password("pass")
            inactive.role = RoleEnum.OPERATORE
            inactive.is_active = False
        await db_session.commit()
        await db_session.refresh(inactive)

        response = await client.post(
            "/api/v1/auth/login",
            json={"username": "inactive", "password": "pass"},
        )
        assert response.status_code == 403


class TestMe:
    async def test_me_with_valid_token(self, client: AsyncClient, test_user):
        """GET /me with valid access token returns user info."""
        # Login first
        login_resp = await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        access_token = login_resp.json()["access_token"]

        # Use Authorization header
        response = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": f"Bearer {access_token}"},
        )
        assert response.status_code == 200
        data = response.json()
        assert data["username"] == "testuser"
        assert data["role"] == "operatore"
        assert "canCreate" in data["capabilities"]
        assert "canEdit" in data["capabilities"]
        assert "canDelete" not in data["capabilities"]

    async def test_me_with_cookie_token(self, client: AsyncClient, test_user):
        """GET /me with access token cookie works."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        # Cookie is automatically sent
        response = await client.get("/api/v1/auth/me")
        assert response.status_code == 200

    async def test_me_without_token(self, client: AsyncClient):
        """GET /me without token returns 401."""
        response = await client.get("/api/v1/auth/me")
        assert response.status_code == 401

    async def test_me_with_invalid_token(self, client: AsyncClient):
        """GET /me with invalid token returns 401."""
        response = await client.get(
            "/api/v1/auth/me",
            headers={"Authorization": "Bearer invalid-token"},
        )
        assert response.status_code == 401


class TestRefresh:
    async def test_refresh_rotates_token(self, client: AsyncClient, test_user):
        """Refresh returns new access token and rotates refresh cookie."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        old_refresh = client.cookies.get("refresh_token")

        response = await client.post("/api/v1/auth/refresh")
        assert response.status_code == 200
        data = response.json()
        assert "access_token" in data

        new_refresh = client.cookies.get("refresh_token")
        assert new_refresh != old_refresh

    async def test_refresh_revokes_old_session(self, client: AsyncClient, test_user, db_session):
        """Old refresh token cannot be used again."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        old_refresh = client.cookies.get("refresh_token")

        # First refresh - succeeds
        await client.post("/api/v1/auth/refresh")

        # Try to use old refresh token manually
        from app.auth.security import hash_refresh_token
        from app.models import RefreshSession
        from sqlalchemy import select

        result = await db_session.execute(
            select(RefreshSession).where(RefreshSession.token_hash == hash_refresh_token(old_refresh))
        )
        old_session = result.scalar_one()
        assert old_session.revoked_at is not None
        assert old_session.replaced_by is not None

    async def test_refresh_reuse_detection_revokes_all(self, client: AsyncClient, test_user, db_session):
        """Reusing a revoked refresh token revokes ALL user sessions."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        old_refresh = client.cookies.get("refresh_token")

        # First refresh
        await client.post("/api/v1/auth/refresh")
        new_refresh = client.cookies.get("refresh_token")

        # Create second session (simulate another device)
        from app.auth.security import create_refresh_token, hash_refresh_token
        from app.models import RefreshSession
        from datetime import datetime, timedelta, timezone

        second_token = create_refresh_token()
        second_hash = hash_refresh_token(second_token)
        second_session = RefreshSession(
            user_id=test_user.id,
            token_hash=second_hash,
            expires_at=datetime.now(timezone.utc) + timedelta(days=7),
        )
        db_session.add(second_session)
        # La rotazione è avvenuta "2 minuti fa": fuori dalla tolleranza per i refresh
        # concorrenti (refresh_reuse_grace_seconds, PR-11).
        from sqlalchemy import update as sa_update
        await db_session.execute(
            sa_update(RefreshSession)
            .where(RefreshSession.token_hash == hash_refresh_token(old_refresh))
            .values(revoked_at=datetime.now(timezone.utc) - timedelta(minutes=2))
        )
        await db_session.commit()

        # Now try to reuse OLD revoked token
        # Clear cookie jar so httpx uses our explicit cookie (not the new one from jar)
        client.cookies.clear()
        response = await client.post(
            "/api/v1/auth/refresh",
            cookies={"refresh_token": old_refresh},
        )
        assert response.status_code == 401
        assert "riutilizzato" in response.json()["detail"].lower()

        # Verify both sessions revoked
        from sqlalchemy import select
        result = await db_session.execute(
            select(RefreshSession).where(RefreshSession.user_id == test_user.id)
        )
        sessions = result.scalars().all()
        for s in sessions:
            assert s.revoked_at is not None

    async def test_refresh_without_cookie(self, client: AsyncClient):
        """Refresh without cookie returns 401."""
        response = await client.post("/api/v1/auth/refresh")
        assert response.status_code == 401

    async def test_refresh_expired_token(self, client: AsyncClient, test_user, db_session):
        """Expired refresh token returns 401."""
        from app.auth.security import create_refresh_token, hash_refresh_token
        from app.models import RefreshSession
        from datetime import datetime, timezone, timedelta

        expired_token = create_refresh_token()
        expired_hash = hash_refresh_token(expired_token)
        expired_session = RefreshSession(
            user_id=test_user.id,
            token_hash=expired_hash,
            expires_at=datetime.now(timezone.utc) - timedelta(days=1),
        )
        db_session.add(expired_session)
        await db_session.commit()

        response = await client.post(
            "/api/v1/auth/refresh",
            cookies={"refresh_token": expired_token},
        )
        assert response.status_code == 401
        assert "scaduta" in response.json()["detail"].lower()


class TestLogout:
    async def test_logout_revokes_current_session(self, client: AsyncClient, test_user, db_session):
        """Logout revokes only current session."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        refresh_token = client.cookies.get("refresh_token")

        response = await client.post("/api/v1/auth/logout")
        assert response.status_code == 204
        # httpx test client doesn't process delete_cookie headers
        # Verify cookies are cleared via response headers
        set_cookie = response.headers.get("set-cookie", "")
        assert 'refresh_token="";' in set_cookie and ("Max-Age=0" in set_cookie or "expires=" in set_cookie)
        assert 'access_token="";' in set_cookie and ("Max-Age=0" in set_cookie or "expires=" in set_cookie)

        # Session should be revoked
        from app.auth.security import hash_refresh_token
        from app.models import RefreshSession
        from sqlalchemy import select

        result = await db_session.execute(
            select(RefreshSession).where(RefreshSession.token_hash == hash_refresh_token(refresh_token))
        )
        session = result.scalar_one()
        assert session.revoked_at is not None

    async def test_logout_clears_cookies(self, client: AsyncClient, test_user):
        """Logout clears both cookies."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        response = await client.post("/api/v1/auth/logout")
        assert response.status_code == 204
        # httpx test client doesn't process delete_cookie headers
        # Verify cookies are cleared via response headers
        set_cookie = response.headers.get("set-cookie", "")
        assert 'refresh_token="";' in set_cookie and ("Max-Age=0" in set_cookie or "expires=" in set_cookie)
        assert 'access_token="";' in set_cookie and ("Max-Age=0" in set_cookie or "expires=" in set_cookie)


class TestLogoutAll:
    async def test_logout_all_revokes_all_sessions(self, client: AsyncClient, test_user, db_session):
        """Logout-all revokes all sessions for user."""
        # Create multiple sessions
        from app.auth.security import create_refresh_token, hash_refresh_token
        from app.models import RefreshSession
        from datetime import datetime, timezone, timedelta

        for _ in range(3):
            token = create_refresh_token()
            session = RefreshSession(
                user_id=test_user.id,
                token_hash=hash_refresh_token(token),
                expires_at=datetime.now(timezone.utc) + timedelta(days=7),
            )
            db_session.add(session)
        await db_session.commit()

        # Login to get authenticated
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )

        response = await client.post("/api/v1/auth/logout-all")
        assert response.status_code == 204

        # All sessions revoked
        from sqlalchemy import select
        result = await db_session.execute(
            select(RefreshSession).where(RefreshSession.user_id == test_user.id)
        )
        sessions = result.scalars().all()
        for s in sessions:
            assert s.revoked_at is not None


class TestSessionPersistence:
    async def test_refresh_token_persists_after_restart(self, client: AsyncClient, test_user, db_session):
        """Valid refresh token works after 'restart' (new app instance with same DB)."""
        # Login
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        refresh_token = client.cookies.get("refresh_token")

        # Simulate restart by creating new client (same DB)
        from httpx import ASGITransport
        from app.main import app
        from app.database import get_db

        app.dependency_overrides[get_db] = lambda: db_session
        transport = ASGITransport(app=app)
        async with AsyncClient(transport=transport, base_url="http://test") as new_client:
            new_client.cookies.set("refresh_token", refresh_token)
            response = await new_client.post("/api/v1/auth/refresh")
            assert response.status_code == 200
            assert "access_token" in response.json()


class TestCapabilities:
    async def test_operatore_capabilities(self, client: AsyncClient, test_user):
        """Operatore has create/edit but not delete/admin."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "testuser", "password": "testpass123"},
        )
        response = await client.get("/api/v1/auth/me")
        caps = response.json()["capabilities"]
        assert "canCreate" in caps
        assert "canEdit" in caps
        assert "canDelete" not in caps
        assert "canAccessSettings" not in caps

    async def test_admin_capabilities(self, client: AsyncClient, admin_user):
        """Admin has all capabilities."""
        await client.post(
            "/api/v1/auth/login",
            json={"username": "admin", "password": "adminpass123"},
        )
        response = await client.get("/api/v1/auth/me")
        caps = response.json()["capabilities"]
        assert "canCreate" in caps
        assert "canEdit" in caps
        assert "canDelete" in caps
        assert "canAccessSettings" in caps

    async def test_lettura_capabilities(self, client: AsyncClient, db_session):
        """Lettura has only read and print."""
        from sqlalchemy import select
        from app.models import User, RoleEnum
        from app.auth.security import hash_password

        result = await db_session.execute(select(User).where(User.username == "lettura"))
        user = result.scalar_one_or_none()
        if user is None:
            user = User(
                username="lettura",
                password_hash=hash_password("pass"),
                role=RoleEnum.LETTURA,
                is_active=True,
            )
            db_session.add(user)
        else:
            user.password_hash = hash_password("pass")
            user.role = RoleEnum.LETTURA
            user.is_active = True
        await db_session.commit()
        await db_session.refresh(user)

        await client.post(
            "/api/v1/auth/login",
            json={"username": "lettura", "password": "pass"},
        )
        response = await client.get("/api/v1/auth/me")
        caps = response.json()["capabilities"]
        assert "canRead" in caps
        assert "canPrintLabels" in caps
        assert "canCreate" not in caps
        assert "canEdit" not in caps
        assert "canDelete" not in caps