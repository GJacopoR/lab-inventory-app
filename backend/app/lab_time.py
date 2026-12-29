"""Giorno di lavoro del laboratorio (audit D43).

Data di produzione, scadenze e lotti scaduti si contano in giorni di calendario del laboratorio
(LAB_TIMEZONE, default Europe/Rome), non in UTC: tra la mezzanotte e le 1-2 in Italia il giorno UTC
è ancora quello prima. Gli istanti (created_at, sessioni…) restano in UTC.
"""
from datetime import date, datetime, time, timezone
from zoneinfo import ZoneInfo

from app.config import settings


def utc_now() -> datetime:
    """Istante corrente. Punto unico da sostituire nei test per fermare l'orologio."""
    return datetime.now(timezone.utc)


def lab_date(moment: datetime) -> date:
    """Il giorno di calendario del laboratorio in un istante."""
    return moment.astimezone(ZoneInfo(settings.lab_timezone)).date()


def lab_today() -> date:
    """Il giorno di oggi nel laboratorio."""
    return lab_date(utc_now())


def lab_day_start(day: date) -> datetime:
    """Mezzanotte del laboratorio con cui inizia `day`."""
    return datetime.combine(day, time.min, tzinfo=ZoneInfo(settings.lab_timezone))
