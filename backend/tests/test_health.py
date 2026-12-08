"""Tests for health and readiness endpoints."""
import pytest
from httpx import AsyncClient
from unittest.mock import AsyncMock, patch, MagicMock

from app.config import settings


class TestHealth:
    async def test_health_liveness(self, client: AsyncClient):
        """Health endpoint returns 200 with status ok."""
        response = await client.get("/health")
        assert response.status_code == 200
        assert response.json() == {"status": "ok"}


class TestReadiness:
    async def test_readiness_db_ok(self, client: AsyncClient):
        """Readiness returns db=true when database is accessible."""
        response = await client.get("/ready")
        assert response.status_code == 200
        data = response.json()
        assert data["db"] is True

    async def test_readiness_ocr_false_when_unavailable(self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch):
        """Readiness returns ocr=false when OCR service is not reachable.

        Forces an unreachable OCR URL so the test is independent of what
        happens to be listening on the machine (port 8001 / 8008 / …).
        """
        monkeypatch.setattr(settings, "ocr_service_url", "http://127.0.0.1:1")
        response = await client.get("/ready")
        data = response.json()
        assert data["ocr"] is False

    @patch("app.api.v1.health.httpx.AsyncClient")
    async def test_readiness_ocr_true_when_healthy(self, mock_client_class, client: AsyncClient):
        """Readiness returns ocr=true when OCR service responds 200."""
        mock_client = AsyncMock()
        mock_response = AsyncMock()
        mock_response.status_code = 200
        mock_client.get.return_value = mock_response
        mock_client_class.return_value.__aenter__.return_value = mock_client

        response = await client.get("/ready")
        assert response.status_code == 200
        data = response.json()
        assert data["ocr"] is True

    @patch("app.api.v1.health.httpx.AsyncClient")
    async def test_readiness_ocr_false_on_timeout(self, mock_client_class, client: AsyncClient):
        """Readiness returns ocr=false on OCR timeout."""
        import httpx
        mock_client = AsyncMock()
        mock_client.get.side_effect = httpx.TimeoutException("Timeout")
        mock_client_class.return_value.__aenter__.return_value = mock_client

        response = await client.get("/ready")
        data = response.json()
        assert data["ocr"] is False

    @patch("app.api.v1.health.httpx.AsyncClient")
    async def test_readiness_ocr_false_on_connection_error(self, mock_client_class, client: AsyncClient):
        """Readiness returns ocr=false on connection error."""
        import httpx
        mock_client = AsyncMock()
        mock_client.get.side_effect = httpx.ConnectError("Connection refused")
        mock_client_class.return_value.__aenter__.return_value = mock_client

        response = await client.get("/ready")
        data = response.json()
        assert data["ocr"] is False

class TestReadinessDatabase:
    async def test_readiness_503_when_db_down(self, client: AsyncClient):
        """DB irraggiungibile: /ready risponde 503 (PR-10a, audit D26), corpo invariato."""
        from app.database import get_db
        from app.main import app

        class _DownSession:
            async def execute(self, *_args, **_kwargs):
                raise ConnectionRefusedError("db giù")

        async def _down_db():
            yield _DownSession()

        app.dependency_overrides[get_db] = _down_db
        response = await client.get("/ready")
        assert response.status_code == 503
        assert response.json()["db"] is False
        assert set(response.json()) == {"db", "ocr"}
        # /health resta 200: il processo è vivo.
        assert (await client.get("/health")).status_code == 200

    async def test_readiness_200_when_only_ocr_down(self, client: AsyncClient, monkeypatch: pytest.MonkeyPatch):
        """OCR giù ma DB su: pronto (200) con ocr=false, funzioni OCR degradate."""
        monkeypatch.setattr(settings, "ocr_service_url", "http://127.0.0.1:1")
        response = await client.get("/ready")
        assert response.status_code == 200
        assert response.json() == {"db": True, "ocr": False}
