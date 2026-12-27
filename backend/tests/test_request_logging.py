"""Log del backend (audit D26): formato delle righe, id della richiesta, niente dati personali."""
import asyncio
import io
import logging
import os
import re
import signal
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

import pytest
import pytest_asyncio
from sqlalchemy.exc import DataError

from app.auth.dependencies import get_current_user
from app.auth.security import hash_password
from app.config import settings
from app.database import get_db
from app.logging_config import LineFormatter, RequestLogMiddleware, configure_logging
from app.main import app
from app.models import RoleEnum, User

HEAD = r"\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}[+-]\d\d:\d\d (INFO|WARNING|ERROR) [\w.]+ \[[\w-]+\] "


@pytest.fixture
def output():
    """Quello che il backend scrive, con lo stesso formato della produzione."""
    stream = io.StringIO()
    handler = logging.StreamHandler(stream)
    handler.setFormatter(LineFormatter())
    root = logging.getLogger()
    root.addHandler(handler)
    yield lambda: stream.getvalue()
    root.removeHandler(handler)


@pytest_asyncio.fixture
async def logged_in(client, test_user):
    resp = await client.post("/api/v1/auth/login", json={"username": "testuser", "password": "testpass123"})
    assert resp.status_code == 200
    return resp


def access_lines(text):
    return [line for line in text.splitlines() if " app.access [" in line]


class TestAccessLine:
    async def test_one_dated_line_per_request_without_query_string(self, client, logged_in, test_user, output):
        resp = await client.get("/api/v1/products?search=Mario%20Rossi&limit=5")
        assert resp.status_code == 200
        text = output()
        lines = access_lines(text)
        assert len(lines) == 1
        assert re.fullmatch(HEAD + rf"GET /api/v1/products 200 \d+ ms utente={test_user.id}", lines[0]), lines[0]
        assert f"[{resp.headers['x-request-id']}]" in lines[0]
        for private in ("Mario", "Rossi", "search", "testuser", "test@example.com", "127.0.0.1"):
            assert private not in text

    async def test_successful_probes_are_silent_failures_are_not(self, client, output):
        assert (await client.get("/health")).status_code == 200
        assert (await client.get("/ready")).status_code == 200
        assert output() == ""

        class BrokenSession:
            async def execute(self, *_):
                raise OSError("database spento")

        app.dependency_overrides[get_db] = lambda: BrokenSession()
        assert (await client.get("/ready")).status_code == 503
        assert re.fullmatch(HEAD + r"GET /ready 503 \d+ ms utente=-", output().strip())

    async def test_cancelled_probe_is_logged(self, output):
        async def hung(scope, receive, send):
            await asyncio.sleep(60)

        scope = {"type": "http", "method": "GET", "path": "/ready", "headers": []}
        probe = asyncio.create_task(RequestLogMiddleware(hung)(scope, None, None))
        await asyncio.sleep(0)
        probe.cancel()
        with pytest.raises(asyncio.CancelledError):
            await probe
        assert re.fullmatch(HEAD + r"GET /ready - \d+ ms utente=-", output().strip())

    async def test_path_cannot_forge_a_line(self, client, output):
        resp = await client.get("/api/v1/x%0A2026-01-01T00:00:00.000+00:00 INFO app.auth [finta] Accesso riuscito")
        assert resp.status_code == 404
        assert len(output().splitlines()) == 1

    async def test_configuration_is_applied_once_and_silences_uvicorn_access(self):
        configure_logging()
        configure_logging()
        assert len([h for h in logging.getLogger().handlers if type(h).__name__ == "_BackendHandler"]) == 1
        assert not logging.getLogger("uvicorn.access").hasHandlers()
        # httpx scrive a INFO l'URL di ogni chiamata all'OCR, anche per ogni /ready.
        assert not logging.getLogger("httpx").isEnabledFor(logging.INFO)


class TestRequestId:
    async def test_id_from_nginx_is_kept(self, client, output):
        rid = "0123456789abcdef0123456789abcdef"
        resp = await client.get("/api/v1/products", headers={"X-Request-ID": rid})
        assert resp.status_code == 401
        assert resp.headers["x-request-id"] == rid
        assert f"[{rid}]" in access_lines(output())[0]

    @pytest.mark.parametrize("bad", ["", "corto", "a" * 65, "mario rossi 1980", "<script>alert(1)</script>"])
    async def test_other_values_are_replaced(self, client, output, bad):
        resp = await client.get("/api/v1/products", headers={"X-Request-ID": bad})
        assert re.fullmatch(r"[0-9a-f]{32}", resp.headers["x-request-id"])
        if bad:
            assert bad not in output()


class TestUnhandledError:
    async def test_500_with_the_id_and_one_traceback_without_values(self, client, output):
        """L'errore del database riporta i valori inviati: nel log resta solo il tipo."""

        email = "mario@example.com"  # fuori da broken(): il traceback riporta le righe di codice

        def broken():
            try:
                raise ValueError("motivo interno")
            except ValueError as exc:
                raise DataError("INSERT INTO suppliers", {"email": email}, Exception(email)) from exc

        app.dependency_overrides[get_current_user] = broken
        resp = await client.get("/api/v1/suppliers")
        assert resp.status_code == 500
        rid = resp.headers["x-request-id"]
        assert resp.json() == {"detail": "Errore interno del server.", "request_id": rid}
        text = output()
        assert text.count("Errore non gestito su GET /api/v1/suppliers") == 1
        assert text.count("sqlalchemy.exc.DataError") == 1
        assert "ValueError: motivo interno" in text
        assert "in broken" in text
        assert "mario" not in text
        assert all(re.match(HEAD, line) and f"[{rid}]" in line for line in text.splitlines())
        assert re.search(r"GET /api/v1/suppliers 500 \d+ ms", access_lines(text)[-1])

    async def test_streamed_body_passes_through_and_a_late_error_is_logged_once(self, output):
        """I pezzi escono appena prodotti; a risposta iniziata non si manda una seconda risposta."""
        sent = []

        async def streaming(scope, receive, send):
            await send({"type": "http.response.start", "status": 200, "headers": []})
            await send({"type": "http.response.body", "body": b"uno", "more_body": True})
            assert [m["type"] for m in sent] == ["http.response.start", "http.response.body"]
            raise OSError("disco pieno")

        async def send(message):
            sent.append(message)

        scope = {"type": "http", "method": "GET", "path": "/file", "headers": []}
        await RequestLogMiddleware(streaming)(scope, None, send)
        assert len(sent) == 2
        assert output().count("OSError: disco pieno") == 1
        assert re.search(r"GET /file 200 \d+ ms utente=-", output())


class TestAuthEvents:
    async def test_events_carry_the_user_id_and_no_secret(self, client, db_session, test_user, output, monkeypatch):
        disabled = User(
            username="spento", email="spento@example.com", password_hash=hash_password("segreta-spento"),
            role=RoleEnum.LETTURA, is_active=False,
        )
        db_session.add(disabled)
        await db_session.commit()
        uid = test_user.id
        secrets = {"testuser", "test@example.com", "spento@example.com", "testpass123", "segreta-spento",
                   "password-sbagliata", "nessuno@example.com"}

        async def login(username, password):
            resp = await client.post("/api/v1/auth/login", json={"username": username, "password": password})
            secrets.update(resp.cookies.values())
            if resp.status_code == 200:
                secrets.add(resp.json()["access_token"])
            return resp

        def last(event):
            assert re.search(HEAD + event + "$", output(), re.M), f"{event}\n{output()}"

        assert (await login("nessuno@example.com", "password-sbagliata")).status_code == 401
        last("Accesso rifiutato: nome utente inesistente")
        assert (await login("testuser", "password-sbagliata")).status_code == 401
        last(f"Accesso rifiutato: password sbagliata, utente={uid}")
        assert (await login("spento", "segreta-spento")).status_code == 403
        last(f"Accesso rifiutato: utente disattivato, utente={disabled.id}")

        first = await login("testuser", "testpass123")
        last(f"Accesso riuscito, utente={uid}")
        old = first.cookies["refresh_token"]
        rotated = await client.post("/api/v1/auth/refresh")
        assert rotated.status_code == 200
        secrets.update(rotated.cookies.values())
        # Riuso oltre la tolleranza: revoca di tutte le sessioni.
        monkeypatch.setattr(settings, "refresh_reuse_grace_seconds", 0)
        client.cookies.clear()
        reused = await client.post("/api/v1/auth/refresh", headers={"Cookie": f"refresh_token={old}"})
        assert reused.status_code == 401
        last(f"Rinnovo con una sessione già usata: revocate tutte, utente={uid}")

        await login("testuser", "testpass123")
        assert (await client.post("/api/v1/auth/logout")).status_code == 204
        last(f"Uscita, utente={uid}")
        again = await login("testuser", "testpass123")
        client.cookies.clear()
        bearer = {"Authorization": f"Bearer {again.json()['access_token']}"}
        assert (await client.post("/api/v1/auth/logout-all", headers=bearer)).status_code == 204
        last(f"Uscita da tutti i dispositivi, utente={uid}")

        monkeypatch.setattr(settings, "login_max_failures_per_user", 1)
        await login("testuser", "password-sbagliata")
        assert (await login("testuser", "testpass123")).status_code == 429
        last(r"Accesso rifiutato: troppi tentativi falliti, bloccato per altri \d+ s")

        text = output()
        for secret in secrets:
            assert secret and secret not in text, "dato personale o segreto nel log"
        assert "Bearer" not in text and "Cookie" not in text


class TestRealServer:
    def test_two_workers_with_the_release_command(self, migrated_database, tmp_path):
        """Come nel rilascio (2 worker, --proxy-headers): ogni richiesta una riga sola, nel nuovo
        formato, qualunque worker risponda, e nessuna riga di accesso di uvicorn. Con l'OCR bloccato
        /ready risponde tardi: se chi controlla (l'HEALTHCHECK) non aspetta, il controllo si vede."""
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            port = s.getsockname()[1]
        ocr = socket.create_server(("127.0.0.1", 0))  # accetta la connessione e non risponde mai
        env = {
            **os.environ, "DATABASE_URL": migrated_database, "ENVIRONMENT": "test", "UPLOAD_DIR": str(tmp_path),
            "JWT_SECRET": "test-secret-key-for-testing-only-32chars", "OCR_TIMEOUT_SECONDS": "1",
            "OCR_SERVICE_URL": f"http://127.0.0.1:{ocr.getsockname()[1]}",
        }
        out = tmp_path / "uvicorn.txt"
        with open(out, "wb") as f:
            proc = subprocess.Popen(
                [sys.executable, "-m", "uvicorn", "app.main:app", "--host", "127.0.0.1", "--port", str(port),
                 "--workers", "2", "--proxy-headers", "--forwarded-allow-ips", "*"],
                cwd=Path(__file__).resolve().parents[1], env=env, stdout=f, stderr=subprocess.STDOUT,
            )

        def get(path, timeout=5):
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}{path}", timeout=timeout) as resp:
                    return resp.status
            except urllib.error.HTTPError as err:
                return err.code

        try:
            for _ in range(150):
                try:
                    if get("/health") == 200:
                        break
                except OSError:
                    time.sleep(0.2)
            assert get("/ready") == 200
            with pytest.raises(OSError):
                get("/ready", timeout=0.3)
            for _ in range(20):
                assert get("/api/v1/products?search=Mario") == 401
        finally:
            proc.send_signal(signal.SIGTERM)
            proc.wait(timeout=30)
            ocr.close()

        text = out.read_text()
        assert len(re.findall(rf"^{HEAD}GET /api/v1/products 401 \d+ ms utente=-$", text, re.M)) == 20, text
        assert "Mario" not in text and "HTTP/1.1" not in text
        assert "/health" not in text
        # Il controllo andato a buon fine (anche se lento) non si scrive, quello scaduto sì.
        ready = [line for line in text.splitlines() if "/ready" in line]
        assert len(ready) == 1, text
        expired = r"GET /ready 200 \d+ ms utente=- \(scaduto: connessione chiusa prima della risposta\)"
        assert re.fullmatch(HEAD + expired, ready[0]) and " WARNING " in ready[0]
        # Le righe dei worker di uvicorn hanno lo stesso formato (il processo padre no: non carica l'app).
        assert len(re.findall(rf"^{HEAD}Application startup complete\.$", text, re.M)) == 2, text
