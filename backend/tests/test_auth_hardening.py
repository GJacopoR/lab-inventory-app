"""PR-11 (audit D27, D28): hash bcrypt senza passlib, limite ai login falliti, refresh concorrenti."""
from httpx import AsyncClient
from sqlalchemy import select

from app.auth.rate_limit import LoginRateLimiter
from app.auth.security import hash_password, hash_refresh_token, verify_password
from app.config import settings
from app.models import RefreshSession

LOGIN = "/api/v1/auth/login"


# --- bcrypt ---------------------------------------------------------------------------------
class TestPasswordHashing:
    # Hash generati da passlib (CryptContext(schemes=["bcrypt"])) prima di PR-11.
    PASSLIB_HASH = "$2b$12$TFpsBQnQl9oc2EXTTiu4XOPgHqtlLiYQtH1PsJ2vIFZTg.U4qmPSW"  # passlib-compat-123
    PASSLIB_LONG_HASH = "$2b$12$KNhWvjH3Zv/8TPROACJNEOn.ByPGFJqsiYREioJAslbuIDP61JE/q"  # "x" * 80

    def test_hash_and_verify(self):
        h = hash_password("una-password-lunga")
        assert h.startswith("$2b$")
        assert verify_password("una-password-lunga", h)
        assert not verify_password("altra-password", h)

    def test_existing_passlib_hashes_still_verify(self):
        assert verify_password("passlib-compat-123", self.PASSLIB_HASH)
        assert not verify_password("passlib-compat-124", self.PASSLIB_HASH)
        # passlib troncava a 72 byte: le password più lunghe continuano a funzionare.
        assert verify_password("x" * 80, self.PASSLIB_LONG_HASH)
        assert verify_password("x" * 72, self.PASSLIB_LONG_HASH)

    def test_2a_prefix_and_invalid_hashes(self):
        assert verify_password("passlib-compat-123", "$2a$" + self.PASSLIB_HASH[4:])
        for bad in ["", "non-un-hash", "$2b$12$troppo-corto", "$argon2id$v=19$abc"]:
            assert verify_password("x", bad) is False

    def test_non_ascii_password(self):
        h = hash_password("pässwörd-è-€")
        assert verify_password("pässwörd-è-€", h)
        assert not verify_password("passwörd-è-€", h)


# --- Rate limiter (unità, orologio finto) ---------------------------------------------------
class FakeClock:
    def __init__(self) -> None:
        self.t = 1000.0

    def __call__(self) -> float:
        return self.t


class TestLoginRateLimiterUnit:
    def test_user_limit_window_and_retry_after(self):
        clock = FakeClock()
        rl = LoginRateLimiter(clock=clock)
        for _ in range(3):
            assert rl.retry_after("1.1.1.1", "mario", 3, 100, 60) is None
            rl.record_failure("1.1.1.1", "mario")
            clock.t += 10
        # 3 fallimenti a t=1000,1010,1020; ora t=1030: bloccato fino a 1000+60.
        assert rl.retry_after("1.1.1.1", "mario", 3, 100, 60) == 30
        # Stesso utente da un altro IP: non bloccato (nessun blocco dell'account da remoto).
        assert rl.retry_after("2.2.2.2", "mario", 3, 100, 60) is None
        # Maiuscole e spazi non aggirano il limite.
        assert rl.retry_after("1.1.1.1", " Mario ", 3, 100, 60) == 30
        clock.t = 1061
        assert rl.retry_after("1.1.1.1", "mario", 3, 100, 60) is None

    def test_ip_limit_across_users_and_reset_on_success(self):
        clock = FakeClock()
        rl = LoginRateLimiter(clock=clock)
        for i in range(5):
            rl.record_failure("9.9.9.9", f"utente{i}")
        assert rl.retry_after("9.9.9.9", "altro", 10, 5, 60) is not None
        assert rl.retry_after("8.8.8.8", "altro", 10, 5, 60) is None
        rl2 = LoginRateLimiter(clock=clock)
        for _ in range(2):
            rl2.record_failure("1.1.1.1", "anna")
        rl2.reset_user("1.1.1.1", "anna")
        rl2.record_failure("1.1.1.1", "anna")
        assert rl2.retry_after("1.1.1.1", "anna", 2, 100, 60) is None

    def test_memory_is_bounded(self, monkeypatch):
        import app.auth.rate_limit as mod

        monkeypatch.setattr(mod, "MAX_KEYS", 100)
        clock = FakeClock()
        rl = LoginRateLimiter(clock=clock)
        for i in range(500):
            clock.t += 1
            rl.record_failure(f"10.0.{i // 250}.{i % 250}", f"u{i}")
        assert len(rl._failures) <= 102


# --- Rate limit via API ---------------------------------------------------------------------
class TestLoginRateLimitApi:
    async def test_too_many_failures_then_429_even_with_right_password(self, client: AsyncClient, test_user, monkeypatch):
        monkeypatch.setattr(settings, "login_max_failures_per_user", 3)
        for _ in range(3):
            r = await client.post(LOGIN, json={"username": "testuser", "password": "sbagliata"})
            assert r.status_code == 401
        r = await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})
        assert r.status_code == 429
        assert int(r.headers["Retry-After"]) > 0
        assert "Troppi tentativi" in r.json()["detail"]

    async def test_success_resets_the_user_counter(self, client: AsyncClient, test_user, monkeypatch):
        monkeypatch.setattr(settings, "login_max_failures_per_user", 3)
        for _ in range(2):
            assert (await client.post(LOGIN, json={"username": "testuser", "password": "x"})).status_code == 401
        assert (await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})).status_code == 200
        for _ in range(2):
            assert (await client.post(LOGIN, json={"username": "testuser", "password": "x"})).status_code == 401
        assert (await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})).status_code == 200

    async def test_ip_limit_over_many_usernames(self, client: AsyncClient, test_user, monkeypatch):
        monkeypatch.setattr(settings, "login_max_failures_per_ip", 4)
        for i in range(4):
            assert (await client.post(LOGIN, json={"username": f"nessuno{i}", "password": "x"})).status_code == 401
        assert (await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})).status_code == 429

    async def test_successful_logins_are_not_limited(self, client: AsyncClient, test_user, monkeypatch):
        monkeypatch.setattr(settings, "login_max_failures_per_ip", 2)
        monkeypatch.setattr(settings, "login_max_failures_per_user", 2)
        for _ in range(6):
            assert (await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})).status_code == 200


# --- Refresh concorrenti --------------------------------------------------------------------
async def _session(db_session, token: str) -> RefreshSession:
    result = await db_session.execute(select(RefreshSession).where(RefreshSession.token_hash == hash_refresh_token(token)))
    session = result.scalar_one()
    await db_session.refresh(session)
    return session


class TestRefreshGrace:
    async def test_concurrent_refresh_within_grace_keeps_sessions(self, client: AsyncClient, test_user, db_session):
        await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})
        old = client.cookies.get("refresh_token")
        first = await client.post("/api/v1/auth/refresh")
        assert first.status_code == 200
        rotated = await _session(db_session, old)
        revoked_at, successor = rotated.revoked_at, rotated.replaced_by

        # Seconda scheda: stesso token vecchio, subito dopo.
        client.cookies.clear()
        second = await client.post("/api/v1/auth/refresh", cookies={"refresh_token": old})
        assert second.status_code == 200, second.text

        again = await _session(db_session, old)
        assert again.revoked_at == revoked_at, "la finestra di tolleranza non si allunga"
        assert again.replaced_by == successor, "resta il primo successore"
        result = await db_session.execute(
            select(RefreshSession).where(RefreshSession.user_id == test_user.id, RefreshSession.revoked_at.is_(None))
        )
        assert len(result.scalars().all()) == 2, "entrambe le schede hanno una sessione valida"

    async def test_reuse_after_grace_still_revokes_all(self, client: AsyncClient, test_user, db_session, monkeypatch):
        monkeypatch.setattr(settings, "refresh_reuse_grace_seconds", 0)
        await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})
        old = client.cookies.get("refresh_token")
        assert (await client.post("/api/v1/auth/refresh")).status_code == 200
        client.cookies.clear()
        r = await client.post("/api/v1/auth/refresh", cookies={"refresh_token": old})
        assert r.status_code == 401
        assert "riutilizzato" in r.json()["detail"].lower()

    async def test_logged_out_token_is_not_accepted_by_grace(self, client: AsyncClient, test_user):
        await client.post(LOGIN, json={"username": "testuser", "password": "testpass123"})
        token = client.cookies.get("refresh_token")
        assert (await client.post("/api/v1/auth/logout")).status_code == 204
        client.cookies.clear()
        r = await client.post("/api/v1/auth/refresh", cookies={"refresh_token": token})
        assert r.status_code == 401


def test_defaults_are_conservative():
    assert 0 < settings.refresh_reuse_grace_seconds <= 60
    assert 0 < settings.login_max_failures_per_user <= settings.login_max_failures_per_ip
    assert settings.login_failure_window_seconds >= 300
