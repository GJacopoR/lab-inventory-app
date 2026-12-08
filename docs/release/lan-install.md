# Rilascio in LAN con Docker Compose — installazione (PR-10b)

Guida operativa dell'opzione A approvata in [`lan-release-design.md`](lan-release-design.md).
Copre l'installazione e l'esercizio di base. Backup e restore arrivano con PR-10c, update e
rollback con PR-10d: **fino ad allora non c'è un backup automatico**, quindi non si mettono
dati reali sul server prima di PR-10c.

## 1. Cosa gira

| Servizio | Immagine | Porte pubblicate | Volumi | Note |
|---|---|---|---|---|
| `web` | `<progetto>-web:<tag>`, build multi-stage da [`deploy/lan/web.Dockerfile`](../../deploy/lan/web.Dockerfile): `npm ci && npm run build` (Node 22), poi `nginx:1.27-alpine` | **443** (HTTPS) e **80** (solo redirect) su `LAN_BIND_ADDRESS` | certificati in sola lettura | Configurazione [`deploy/lan/nginx/`](../../deploy/lan/nginx/): stesse regole di `nginx/inventory.conf` (no-cache su `index.html`/`sw.js`, rate limit sul login, documenti fino a 50 MB con timeout 120 s, `/health`, `/ready`) |
| `backend` | `<progetto>-backend:<tag>` da [`deploy/lan/backend.Dockerfile`](../../deploy/lan/backend.Dockerfile) (`python:3.9-slim-bookworm` come la CI, utente non root, 2 worker uvicorn) | nessuna | `uploads` → `/data/uploads` (`UPLOAD_DIR`) | Healthcheck su `/ready` (503 se il DB non risponde) |
| `migrate` | stessa immagine del backend | nessuna | — | Una tantum prima del backend: `alembic upgrade head`; se fallisce il backend non parte |
| `db` | `postgres:16-alpine` | nessuna | `db-data` | Healthcheck `pg_isready` |
| `ocr` | `LAN_OCR_IMAGE` (default `invapp-ocr-service-ocr-service:latest`, costruita nel repository OCR) | **nessuna** (R10) | `ocr-models` (modelli PaddleOCR) | Il backend lo raggiunge come `http://ocr:8008`; limite di memoria `LAN_OCR_MEMORY` (default 4g) |

Tutti i servizi hanno `restart: unless-stopped` (tranne `migrate`) e log `json-file` ruotati
(10 MB × 5 file per servizio). I volumi hanno il prefisso del progetto Compose
(es. `inventory-lan_db-data`).

## 2. Prerequisiti del server

- Linux (default Q-L1: Ubuntu Server 24.04 LTS, 8 GB di RAM, 64 GB di disco), con Docker Engine
  e il plugin `docker compose` dal repository ufficiale, demone abilitato all'avvio
  (`sudo systemctl enable --now docker`). Su Docker Desktop (macOS, Windows) i container non
  ripartono senza l'utente collegato: va bene solo per le prove.
- `openssl` e `curl` (presenti in Ubuntu Server).
- Accesso in uscita per scaricare le immagini base (Docker Hub) e, al primo avvio dell'OCR,
  i modelli PaddleOCR (alcuni MB, finiscono nel volume `ocr-models`).
- L'immagine OCR presente sul server: nel repository `invapp-ocr-service`,
  `docker compose build` produce `invapp-ocr-service-ocr-service:latest`. Il tag `latest` non è
  riproducibile: appena il repository OCR avrà un tag (Q-L11, OCR-1) si imposta
  `LAN_OCR_IMAGE=invapp-ocr-service:<versione>` in `lan.conf`.
- Un nome DNS per il server (Q-L2) e un certificato per quel nome (§4).

## 3. File e cartella di stato

Nel repository:

| File | Ruolo |
|---|---|
| `deploy/lan/compose.yaml` | Progetto Compose (servizi, healthcheck, volumi, log) |
| `deploy/lan/backend.Dockerfile`, `deploy/lan/web.Dockerfile` | Immagini; i rispettivi `*.Dockerfile.dockerignore` ammettono solo i file necessari (niente `.env*`, venv, test, upload) |
| `deploy/lan/nginx/` | Configurazione nginx del container `web` |
| `scripts/lan-install.sh` | Installazione idempotente |
| `scripts/lan-compose.sh` | Wrapper di `docker compose` per ogni operazione; rifiuta `down -v`/`--volumes`/`--rmi` |
| `scripts/lan-smoke.mjs` | Smoke test attraverso nginx (§6) |

La **cartella di stato** (default `deploy/lan/state/`, esclusa da git; altrimenti
`--state-dir` o la variabile `LAN_STATE_DIR`) è creata da `lan-install.sh` con permessi 700:

| Percorso | Contenuto | Permessi |
|---|---|---|
| `lan.conf` | Impostazioni senza segreti: `COMPOSE_PROJECT_NAME`, `LAN_STATE_DIR`, `LAN_SERVER_NAME`, `LAN_PUBLIC_ORIGIN`, `LAN_HTTPS_PORT`, `LAN_HTTP_PORT`, `LAN_BIND_ADDRESS`, `LAN_IMAGE_PREFIX`, `LAN_IMAGE_TAG`, `LAN_OCR_IMAGE`, `LAN_OCR_MEMORY`, opzionale `LAN_CERT_DIR` | 644 |
| `secrets/db` | `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | 600 |
| `secrets/backend` | `DATABASE_URL`, `JWT_SECRET` | 600 |
| `certs/fullchain.pem`, `certs/privkey.pem` | Certificato e chiave per nginx (se `LAN_CERT_DIR` non è impostata) | 644 / 600 |

I segreti sono generati con `openssl rand` (password del DB: 48 caratteri esadecimali;
`JWT_SECRET`: 64) e non vengono mai stampati. Sono variabili d'ambiente dei container:
chi può usare Docker sul server può leggerle con `docker inspect` (equivale ad avere i
permessi di root). La cartella di stato va inclusa nel backup fuori dal server (PR-10c):
senza `secrets/` i dati del volume `db-data` non sono più accessibili.

Il backend legge `TRUSTED_HOSTS` e `CORS_ORIGINS` dal `compose.yaml` come **array JSON**:
pydantic-settings decodifica in JSON le liste lette dall'ambiente, quindi la forma
`a,b,c` (usata da `install-m1b.sh`, D19) impedisce l'avvio.

## 4. Certificati (HTTPS, Q-L3)

nginx legge `fullchain.pem` e `privkey.pem` dalla cartella dei certificati (`<stato>/certs`
o `LAN_CERT_DIR`).

- **Let's Encrypt DNS-01** (default): ottenuto il certificato sull'host con certbot
  (runbook-m1b §8), copiare i file **seguendo i link** di `live/`:
  `sudo cp -L /etc/letsencrypt/live/<nome>/fullchain.pem /etc/letsencrypt/live/<nome>/privkey.pem <cartella certificati>/`,
  poi `scripts/lan-compose.sh exec web nginx -s reload`. La copia automatica al rinnovo
  (hook di certbot) è da aggiungere con PR-10d.
- **CA interna**: stessi due file firmati dalla CA; la radice va installata su ogni dispositivo.
- **Autofirmato** (`--self-signed`): solo per prove; i browser lo segnalano e il service worker
  non si registra, quindi niente PWA installabile né modalità offline.

HTTP senza TLS non è previsto: `COOKIE_SECURE=true` e il service worker richiede HTTPS
(lan-release-design §3).

## 5. Installazione

```bash
git clone <repository> /opt/inventory-app && cd /opt/inventory-app
git checkout <tag di rilascio>
# certificati in deploy/lan/state/certs/ (oppure --cert-dir)
scripts/lan-install.sh --server-name inventario.<dominio-aziendale>
```

Lo script, in ordine:

1. controlla `docker`, `docker compose`, il demone, `openssl` e `curl`;
2. scrive `lan.conf` se manca (alla seconda esecuzione lo riusa senza modificarlo);
3. genera i segreti se mancano (mai sovrascritti; se ne manca solo uno si ferma);
4. controlla i certificati (o ne genera uno autofirmato con `--self-signed`);
5. controlla che l'immagine OCR sia presente;
6. costruisce le immagini `backend` e `web`;
7. avvia `db`, `migrate`, `backend` e `web` e aspetta che siano sani (`up --wait`), poi avvia `ocr`
   senza aspettarlo (al primo avvio scarica i modelli);
8. controlla `/ready` attraverso nginx (200) e riporta lo stato dell'OCR;
9. se il terminale è interattivo, propone di creare il primo admin con
   `python -m app.cli create-user` (email, ruolo e password chiesti dal prompt, mai sulla riga
   di comando).

Opzioni: `scripts/lan-install.sh --help` (porte, indirizzo di bind, nome del progetto,
immagine e memoria dell'OCR, cartella dei certificati).

Primo admin in un secondo momento:

```bash
scripts/lan-compose.sh run --rm --no-deps backend python -m app.cli create-user
```

## 6. Esercizio

```bash
scripts/lan-compose.sh ps                          # stato e salute dei servizi
scripts/lan-compose.sh logs --tail 100 backend     # log (anche web, db, ocr, migrate)
scripts/lan-compose.sh restart backend             # riavvio di un servizio
scripts/lan-compose.sh down                        # ferma lo stack; i volumi restano
scripts/lan-compose.sh up -d                       # riavvia lo stack
curl -s https://<nome>/ready                       # {"db": true, "ocr": true}, 503 se il DB è giù
```

`docker compose down -v` (o `docker volume prune`) cancella DB, upload e modelli OCR:
`lan-compose.sh` lo rifiuta; non va eseguito a mano.

Smoke test attraverso nginx con un utente admin (scrive dati di prova con prefisso
`LAN-SMOKE`, quindi non va lanciato su un'installazione con dati reali):

```bash
LAN_SMOKE_USER=<email> LAN_SMOKE_PASSWORD=<password> \
  node scripts/lan-smoke.mjs --base https://<nome> --http-base http://<nome> --ocr-fixture <immagine.png>
```

Controlla `/health`, `/ready`, `index.html` e `sw.js` senza cache, deep link della SPA,
redirect da HTTP, login con cookie `Secure` e `HttpOnly`, upload da 20 MB, e con
`--ocr-fixture` anche OCR, review, create-lots e inventario. `--insecure` disattiva la
verifica TLS: solo per lo stack di prova con certificato autofirmato.

### Rotazione dei segreti

- `JWT_SECRET`: sostituire il valore in `secrets/backend` con `openssl rand -hex 32`, poi
  `scripts/lan-compose.sh up -d backend`. Tutte le sessioni vengono invalidate.
- Password del DB: `scripts/lan-compose.sh exec db psql -U inventory -d inventory -c "\password inventory"`
  (la nuova password si digita nel prompt), poi aggiornare `POSTGRES_PASSWORD` in `secrets/db`
  e la password dentro `DATABASE_URL` in `secrets/backend`, quindi
  `scripts/lan-compose.sh up -d backend`.

## 7. Problemi noti

| Sintomo | Causa | Rimedio |
|---|---|---|
| `ocr` riparte in ciclo con `tarfile.ReadError: unexpected end of data` | Il primo download dei modelli si è interrotto (container ricreato o rete caduta) e il servizio OCR non scarta l'archivio troncato (difetto del repository OCR, da OCR-1) | `scripts/lan-compose.sh rm -sf ocr`, `docker volume rm <progetto>_ocr-models`, `scripts/lan-compose.sh up -d ocr` e attendere senza interrompere |
| `migrate` esce con 1 | Migrazione fallita o configurazione del backend non valida | `scripts/lan-compose.sh logs migrate`; il backend resta fermo finché `migrate` non riesce |
| `/ready` 200 con `"ocr": false` | OCR in avvio o fermo | `scripts/lan-compose.sh ps ocr`; l'estrazione risponde 502 finché l'OCR non è pronto |
| 400 "Invalid host header" | Il nome usato dal browser non è `LAN_SERVER_NAME` | Usare il nome configurato (o aggiornare `lan.conf` e `up -d`) |

## 8. Prova su questa macchina (lan-release-design §7.3)

Progetto separato, porte solo su `127.0.0.1`, cartella di stato fuori dal repository, nessun
contatto con demo (55432/8009/5173) ed E2E (55433/8010/5174/8008):

```bash
scripts/lan-install.sh --server-name localhost --state-dir <cartella temporanea> \
  --project inventory-lan-test --https-port 8443 --http-port 8088 --bind 127.0.0.1 \
  --self-signed --ocr-memory 3500m --no-admin
```

Il secondo OCR occupa circa 2,7 GB come quello della E2E: con 8 GB assegnati a Docker
entrambi entrano, con meno conviene abbassare `--ocr-memory` o fermare lo stack di prova
dopo l'uso (`scripts/lan-compose.sh --state-dir <cartella> down`). I volumi del progetto di
prova (`inventory-lan-test_*`) si rimuovono solo a mano, con `docker volume rm`.

Esito della prova di PR-10b: [`lan-release-design.md`](lan-release-design.md) §6.

## 9. Limiti attuali

- Nessun backup automatico né restore (PR-10c); nessuno script di update e rollback (PR-10d):
  un nuovo tag si installa oggi con `git checkout <tag>` e `scripts/lan-install.sh`, che
  ricostruisce le immagini e riesegue `alembic upgrade head`, senza backup né `check-data` prima.
- Avvio automatico al boot provato solo con il server Linux reale (Docker Desktop non lo garantisce).
- Immagine OCR `latest` non riproducibile finché il repository OCR non ha un tag (Q-L11).
- `scripts/install-m1b.sh` e `systemd/inventory-backend.service` (installazione sull'host,
  M1B-A) restano come riferimento finché questa installazione non è provata sul server reale.
