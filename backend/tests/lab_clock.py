"""Orologio fermo per i test che dipendono dal giorno del laboratorio (app/lab_time.py, D43)."""
from datetime import datetime, timezone


def stop_clock(monkeypatch, utc: str) -> None:
    """Ferma `lab_today()` all'istante UTC indicato, es. "2026-12-26T23:30"."""
    now = datetime.fromisoformat(utc).replace(tzinfo=timezone.utc)
    monkeypatch.setattr("app.lab_time.utc_now", lambda: now)
