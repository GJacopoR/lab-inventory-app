"""D43: data di produzione e lotti scaduti nel giorno del laboratorio (Europe/Rome), non in UTC."""
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

import pytest
from httpx import AsyncClient
from pydantic import ValidationError

from app import config
from app.config import Settings, settings
from app.lab_time import lab_day_start, lab_today
from app.models import Lot, Movement, Product

from .lab_clock import stop_clock

OPERATORE = {"username": "testuser", "password": "testpass123"}
PREP = {"produced_quantity": 1, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated"}
TODAY = date(2026, 12, 27)


@pytest.mark.parametrize("utc,expected", [
    ("2026-12-26T22:59", date(2026, 12, 26)),   # 23:59 a Roma, ora solare
    ("2026-12-26T23:00", date(2026, 12, 27)),   # mezzanotte: in UTC è ancora il 26
    ("2026-07-14T21:59", date(2026, 7, 14)),    # 23:59 a Roma, ora legale
    ("2026-07-14T22:00", date(2026, 7, 15)),
    ("2026-07-14T23:59", date(2026, 7, 15)),    # 01:59
    ("2026-12-31T23:30", date(2027, 1, 1)),
])
def test_lab_today_around_midnight_in_rome(monkeypatch, utc, expected):
    stop_clock(monkeypatch, utc)
    assert lab_today() == expected


def test_lab_timezone_is_configurable(monkeypatch):
    stop_clock(monkeypatch, "2026-12-27T02:00")
    monkeypatch.setattr(settings, "lab_timezone", "America/New_York")
    assert lab_today() == date(2026, 12, 26)
    assert lab_day_start(date(2026, 12, 26)) == datetime(2026, 12, 26, 5, tzinfo=timezone.utc)


class TestTimezoneSetting:
    def test_default_and_spaces(self):
        assert Settings(_env_file=None).lab_timezone == "Europe/Rome"
        assert Settings(_env_file=None, lab_timezone=" Europe/Paris ").lab_timezone == "Europe/Paris"

    @pytest.mark.parametrize("value", ["Roma", "", "Europe", "../Europe/Rome"])
    def test_unknown_zone_blocks_startup_with_a_clear_message(self, value):
        with pytest.raises(ValidationError) as exc:
            Settings(_env_file=None, lab_timezone=value)
        assert "LAB_TIMEZONE: fuso orario" in str(exc.value) and "Europe/Rome" in str(exc.value)

    def test_missing_zone_data_is_named(self, monkeypatch):
        def no_data(key):
            raise ZoneInfoNotFoundError(key)

        monkeypatch.setattr(config, "ZoneInfo", no_data)
        monkeypatch.setattr(config, "available_timezones", lambda: set())
        with pytest.raises(ValidationError) as exc:
            Settings(_env_file=None)
        assert "tzdata" in str(exc.value)


@pytest.fixture
async def recipe_url(client: AsyncClient, test_user, db_session) -> str:
    """Ricetta con un ingrediente già verificato (D49), accesso come operatore."""
    product = Product(name="Farina D43", default_unit="kg", allergens_verified_at=datetime.now(timezone.utc))
    db_session.add(product)
    await db_session.commit()
    assert (await client.post("/api/v1/auth/login", json=OPERATORE)).status_code == 200
    recipe = await client.post("/api/v1/recipes", json={
        "name": "Pane D43", "expected_yield": 1, "yield_unit": "kg",
        "ingredients": [{"product_id": product.id, "quantity": 1, "unit": "kg"}],
    })
    assert recipe.status_code == 201, recipe.text
    return f"/api/v1/recipes/{recipe.json()['id']}/preparations"


class TestProductionDate:
    @pytest.mark.parametrize("utc,day,expires,lot", [
        ("2026-12-26T23:30", "2026-12-27", "2026-12-30", "L20261227-01"),   # 00:30, ora solare
        ("2026-07-14T23:30", "2026-07-15", "2026-07-18", "L20260715-01"),   # 01:30, ora legale
    ])
    async def test_default_after_midnight_is_the_day_in_rome(self, client, recipe_url, monkeypatch, utc, day, expires, lot):
        stop_clock(monkeypatch, utc)
        r = await client.post(recipe_url, json=PREP)
        assert r.status_code == 201, r.text
        prep = r.json()
        assert (prep["produced_at"], prep["expires_at"], prep["lot_code"]) == (day, expires, lot)
        assert prep["label"]["producedAt"] == day and prep["label"]["expiresAt"] == expires
        # Il giorno mostrato dal telefono è lo stesso: non viene preso per una data futura.
        assert (await client.post(recipe_url, json=dict(PREP, produced_at=day))).status_code == 201

    @pytest.mark.parametrize("days_ago,preset,code", [
        (0, "3_days", None),
        (-1, "3_days", "production_date_in_future"),
        (3, "3_days", None),                          # scade oggi: si può ancora etichettare
        (4, "3_days", "label_already_expired"),
        (7, "7_days", None),
        (8, "7_days", "label_already_expired"),
        (366, "2_years", None),
        (367, "2_years", "production_date_too_old"),
        (367, "3_days", "production_date_too_old"),   # l'errore è l'anno, non la durata
    ])
    async def test_boundaries(self, client, recipe_url, monkeypatch, days_ago, preset, code):
        stop_clock(monkeypatch, "2026-12-27T11:00")
        produced = TODAY - timedelta(days=days_ago)
        r = await client.post(recipe_url, json=dict(PREP, shelf_life_preset=preset, produced_at=produced.isoformat()))
        if code is None:
            assert r.status_code == 201, r.text
            assert r.json()["produced_at"] == produced.isoformat()
            assert r.json()["lot_code"] == f"L{produced:%Y%m%d}-01", "il lotto porta il giorno di produzione"
        else:
            assert r.status_code == 422 and r.json()["detail"]["code"] == code, r.text

    async def test_messages_and_no_lot_number_wasted(self, client, recipe_url, monkeypatch):
        stop_clock(monkeypatch, "2026-12-27T11:00")
        for produced, message in [
            ("2026-12-28", "La data di produzione (28/12/2026) è nel futuro: oggi è il 27/12/2026."),
            ("2025-12-20", "La data di produzione (20/12/2025) è di oltre un anno fa: controlla l'anno."),
            ("2026-12-20", "L'etichetta sarebbe già scaduta il 23/12/2026: controlla la data di produzione e la durata."),
        ]:
            r = await client.post(recipe_url, json=dict(PREP, produced_at=produced))
            assert r.status_code == 422 and r.json()["detail"]["message"] == message
        # Date estreme: 422, non un errore del server nel calcolo della scadenza.
        for produced in ("0001-01-01", "9999-12-31"):
            assert (await client.post(recipe_url, json=dict(PREP, produced_at=produced))).status_code == 422
        # Stesso giorno di un rifiuto, con una durata valida: il numero di lotto è ancora il primo.
        r = await client.post(recipe_url, json=dict(PREP, produced_at="2026-12-20", shelf_life_preset="7_days"))
        assert r.status_code == 201 and r.json()["lot_code"] == "L20261220-01"


class TestInventoryExpiryDay:
    """Un lotto che scade il 27 vale per tutto il 27: è scaduto dal 28, contando i giorni a Roma."""

    async def _ids(self, client, expiry):
        r = await client.get("/api/v1/inventory", params={"expiry": expiry})
        assert r.status_code == 200, r.text
        return {row["name"] for row in r.json()}

    async def test_filters_use_the_day_in_rome(self, client, test_user, db_session, monkeypatch):
        # La data scritta dall'operatore è salvata come mezzanotte del server: UTC nel container,
        # Roma quando il backend gira su un computer in Italia.
        rome = ZoneInfo("Europe/Rome")
        lots = {
            "scade 27 (UTC)": datetime(2026, 12, 27, tzinfo=timezone.utc),
            "scade 27 (Roma)": datetime(2026, 12, 27, tzinfo=rome),
            "scade 26/01": datetime(2027, 1, 26, tzinfo=timezone.utc),
            "scade 27/01": datetime(2027, 1, 27, tzinfo=timezone.utc),
        }
        for name, expiry in lots.items():
            product = Product(name=name, default_unit="kg")
            db_session.add(product)
            await db_session.flush()
            lot = Lot(product_id=product.id, lot_number="A", quantity=1, expiry_date=expiry)
            db_session.add(lot)
            await db_session.flush()
            db_session.add(Movement(product_id=product.id, lot_id=lot.id, type="IN", quantity=1))
        await db_session.commit()
        assert (await client.post("/api/v1/auth/login", json=OPERATORE)).status_code == 200
        day27 = {"scade 27 (UTC)", "scade 27 (Roma)"}

        for utc in ("2026-12-26T23:30", "2026-12-27T11:00", "2026-12-27T22:59"):    # il 27 a Roma
            stop_clock(monkeypatch, utc)
            assert await self._ids(client, "expired") == set(), utc
            assert await self._ids(client, "expiring") == day27 | {"scade 26/01"}, utc

        stop_clock(monkeypatch, "2026-12-27T23:30")                                  # 00:30 del 28
        assert await self._ids(client, "expired") == day27
        assert await self._ids(client, "expiring") == {"scade 26/01", "scade 27/01"}
