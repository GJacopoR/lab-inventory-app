"""Dati di esempio e controlli via API per la prova di restore (scripts/lan-backup-drill.sh).

Gira DENTRO il container backend del progetto di prova (python -, solo libreria standard),
contro http://127.0.0.1:8000: nessuna porta pubblicata. La password dell'utente di prova arriva
dalla variabile DRILL_PASSWORD e non viene mai stampata.

    python - seed [N]        crea utente, fornitore, prodotto, lotto, movimento IN e 2 documenti;
                             con N > 0 anche N prodotti con lotto e movimento e N/50 documenti
                             da 1 MB di byte casuali (volume per misurare i tempi);
                             stampa un JSON con gli id e lo sha256 dei file caricati
    python - prepare JSON    crea una preparazione (la prima volta anche la ricetta, con il prodotto
                             di "seed") e stampa il codice lotto della sua etichetta
    python - verify JSON     login, lettura del lotto e download dei documenti: confronto con JSON
"""
import asyncio
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
import uuid

BASE = "http://127.0.0.1:8000/api/v1"
USER = "drill-admin@example.invalid"
PASSWORD = os.environ.get("DRILL_PASSWORD", "")
TOKEN = ""


def call(method, path, payload=None, body=None, content_type=None, raw=False):
    headers = {}
    if TOKEN:
        headers["Authorization"] = "Bearer " + TOKEN
    data = None
    if payload is not None:
        data = json.dumps(payload).encode()
        headers["Content-Type"] = "application/json"
    elif body is not None:
        data = body
        headers["Content-Type"] = content_type
    req = urllib.request.Request(BASE + path, data=data, method=method, headers=headers)
    try:
        with urllib.request.urlopen(req, timeout=30) as res:
            content = res.read()
            return res.status, (content if raw else json.loads(content or b"null"))
    except urllib.error.HTTPError as err:
        raise SystemExit(f"{method} {path}: HTTP {err.code}") from None


def login():
    global TOKEN
    if len(PASSWORD) < 8:
        raise SystemExit("DRILL_PASSWORD mancante")
    _, body = call("POST", "/auth/login", {"username": USER, "password": PASSWORD})
    TOKEN = body["access_token"]


def png(size, seed):
    head = bytes([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A])
    block = hashlib.sha256(seed.encode()).digest()
    return head + (block * (size // len(block) + 1))[: size - len(head)]


def upload(name, data):
    boundary = uuid.uuid4().hex
    body = (
        f"--{boundary}\r\nContent-Disposition: form-data; name=\"file\"; filename=\"{name}\"\r\n"
        f"Content-Type: image/png\r\n\r\n"
    ).encode() + data + f"\r\n--{boundary}--\r\n".encode()
    status, doc = call("POST", "/documents/upload", body=body, content_type=f"multipart/form-data; boundary={boundary}")
    assert status == 201, status
    return doc["id"]


def seed(scale=0):
    from app.cli import create_user_in_db
    from app.models import RoleEnum

    asyncio.run(create_user_in_db(USER, RoleEnum.ADMIN, PASSWORD))
    login()
    stamp = uuid.uuid4().hex[:8]
    _, sup = call("POST", "/suppliers", {"name": f"DRILL Fornitore {stamp}"})
    _, prod = call("POST", "/products", {"name": f"DRILL Prodotto {stamp}", "default_unit": "kg", "default_supplier_id": sup["id"]})
    lot_number = f"DRILL-{stamp}"
    _, lot = call("POST", "/lots", {"product_id": prod["id"], "supplier_id": sup["id"], "quantity": 12.5, "lot_number": lot_number})
    call("POST", "/movements", {"product_id": prod["id"], "lot_id": lot["id"], "supplier_id": sup["id"], "type": "IN", "quantity": 12.5, "note": "drill"})
    docs = {}
    for name, size in (("drill-a.png", 300_000), ("drill-b.png", 1_200_000)):
        data = png(size, name + stamp)
        docs[str(upload(name, data))] = hashlib.sha256(data).hexdigest()
    for i in range(scale):
        _, p = call("POST", "/products", {"name": f"DRILL Volume {stamp} {i}", "default_unit": "pz"})
        _, lt = call("POST", "/lots", {"product_id": p["id"], "supplier_id": sup["id"], "quantity": 5, "lot_number": f"V-{stamp}-{i}"})
        call("POST", "/movements", {"product_id": p["id"], "lot_id": lt["id"], "type": "IN", "quantity": 5})
    for i in range(scale // 50):
        upload(f"drill-volume-{i}.png", png(16, str(i)) + os.urandom(1_000_000))
    print(json.dumps({"lot_id": lot["id"], "lot_number": lot_number, "documents": docs}))


def prepare(expected):
    login()
    _, recipes = call("GET", "/recipes")
    recipe = next((r for r in recipes if r["name"] == "DRILL Ricetta"), None)
    if recipe is None:
        _, lot = call("GET", f"/lots/{expected['lot_id']}")
        product_id = lot["product_id"]
        call("POST", f"/products/{product_id}/allergens/confirm", {"allergens": [], "may_contain": [], "no_allergens": True})
        _, recipe = call("POST", "/recipes", {
            "name": "DRILL Ricetta", "expected_yield": 1, "yield_unit": "kg",
            "ingredients": [{"product_id": product_id, "quantity": 1, "unit": "kg"}],
        })
    _, prep = call("POST", f"/recipes/{recipe['id']}/preparations", {
        "produced_quantity": 1, "shelf_life_preset": "3_days", "date_type": "use_by", "storage_condition": "refrigerated",
    })
    print(prep["lot_code"])


def verify(expected):
    login()
    _, lot = call("GET", f"/lots/{expected['lot_id']}")
    assert lot["lot_number"] == expected["lot_number"], "lotto diverso"
    for doc_id, sha in expected["documents"].items():
        _, content = call("GET", f"/documents/{doc_id}/file", raw=True)
        assert hashlib.sha256(content).hexdigest() == sha, f"file del documento {doc_id} diverso"
    print(f"login ok; lotto {lot['lot_number']} letto; {len(expected['documents'])} documenti scaricati con sha256 identico")


if __name__ == "__main__":
    if sys.argv[1:2] == ["seed"]:
        seed(int(sys.argv[2]) if len(sys.argv) > 2 else 0)
    elif sys.argv[1:2] == ["prepare"]:
        prepare(json.loads(sys.argv[2]))
    elif sys.argv[1:2] == ["verify"]:
        verify(json.loads(sys.argv[2]))
    else:
        raise SystemExit(__doc__)
