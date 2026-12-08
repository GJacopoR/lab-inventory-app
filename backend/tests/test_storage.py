"""Cartella degli upload configurabile (PR-10a, audit D17)."""
import os

import pytest

from app.config import settings
from app.storage import LEGACY_UPLOAD_DIR, InvalidStoragePath, document_file_path, upload_dir
from .integrity_helpers import _login

PDF = b"%PDF-1.4 upload-dir test"


class TestUploadDirSetting:
    def test_default_is_legacy_folder(self, monkeypatch):
        monkeypatch.setattr(settings, "upload_dir", "")
        assert upload_dir() == os.path.abspath(LEGACY_UPLOAD_DIR)
        assert upload_dir().endswith(os.path.join("app", "api", "uploads"))

    def test_configured_folder(self, monkeypatch, tmp_path):
        monkeypatch.setattr(settings, "upload_dir", str(tmp_path))
        assert upload_dir() == str(tmp_path)
        assert document_file_path("uploads/abc.pdf") == os.path.join(str(tmp_path), "abc.pdf")

    def test_tests_never_use_legacy_folder(self):
        """conftest punta UPLOAD_DIR a una cartella temporanea della sessione."""
        assert upload_dir() != os.path.abspath(LEGACY_UPLOAD_DIR)

    @pytest.mark.parametrize("bad", ["", "../secret.pdf", "uploads/../../x.pdf", "/etc/passwd", "\\\\host\\x"])
    def test_rejects_paths_outside_folder(self, bad):
        with pytest.raises(InvalidStoragePath):
            document_file_path(bad)

    def test_rejects_symlink_escaping_folder(self, monkeypatch, tmp_path):
        base = tmp_path / "uploads"
        base.mkdir()
        outside = tmp_path / "fuori.pdf"
        outside.write_bytes(PDF)
        (base / "link.pdf").symlink_to(outside)
        monkeypatch.setattr(settings, "upload_dir", str(base))
        with pytest.raises(InvalidStoragePath):
            document_file_path("uploads/link.pdf")


@pytest.mark.asyncio
class TestUploadFlowUsesConfiguredFolder:
    async def test_upload_download_delete(self, client, admin_user, monkeypatch, tmp_path):
        target = tmp_path / "lan-uploads"  # non esiste ancora: la crea l'upload
        monkeypatch.setattr(settings, "upload_dir", str(target))
        await _login(client)

        r = await client.post(
            "/api/v1/documents/upload",
            files={"file": ("ddt.pdf", PDF, "application/pdf")},
        )
        assert r.status_code == 201, r.text
        doc = r.json()
        assert doc["storage_path"].startswith("uploads/")
        stored = target / os.path.basename(doc["storage_path"])
        assert stored.read_bytes() == PDF
        assert not os.path.exists(os.path.join(LEGACY_UPLOAD_DIR, stored.name))

        r = await client.get(f"/api/v1/documents/{doc['id']}/file")
        assert r.status_code == 200
        assert r.content == PDF

        assert (await client.delete(f"/api/v1/documents/{doc['id']}")).status_code == 204
        assert not stored.exists()

    async def test_file_endpoint_rejects_traversal(self, client, admin_user):
        await _login(client)
        r = await client.post(
            "/api/v1/documents",
            json={
                "file_name": "x.pdf", "stored_filename": "x.pdf", "storage_path": "../../etc/passwd",
                "mime_type": "application/pdf", "file_size": 1, "file_hash": "sha256:x",
            },
        )
        assert r.status_code == 201, r.text
        r = await client.get(f"/api/v1/documents/{r.json()['id']}/file")
        assert r.status_code == 400
