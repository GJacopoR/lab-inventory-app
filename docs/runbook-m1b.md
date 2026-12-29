# Runbook Operativo M1B-A

**Versione**: 1.0  
**Data**: 2026-10-16  
**Stato**: Approvato per M1B-A  
**Perimetro**: Frontend auth integrata, nginx HTTPS, PostgreSQL nativo, Certbot DNS-01, systemd

> **Rilascio in LAN con Docker Compose (opzione A approvata, PR-10b)**: l'installazione e
> l'esercizio dello stack Compose sono in [`docs/release/lan-install.md`](release/lan-install.md).
> Questo runbook descrive l'installazione sull'host (M1B-A, `install-m1b.sh`), che resta come
> riferimento finché lo stack Compose non è provato sul server reale. Le sezioni su segreti,
> schema e `check-data` (§7) e certificati (§8) valgono anche per lo stack Compose; backup e
> restore sono in `lan-install.md` §8, update, rollback e stato in §9 (`scripts/lan-update.sh`
> esegue da solo backup, `check-data` e migrazione).

---

## 1. Perimetro M1B-A

### Incluso
- Frontend auth integrata contro backend API reale (login, me, refresh, logout, logout-all, offline handling)
- nginx reverse proxy HTTPS stesso origin (LAN)
- PostgreSQL nativo (no Docker in produzione)
- Certbot DNS-01 per certificati Let's Encrypt
- systemd services per backend, nginx, certbot renewal
- Installer guidato con dry-run (`scripts/install-m1b.sh`)
- E2E auth tests contro backend reale (`npm run test:e2e:auth`)

### Escluso (M1B-A)
- **Nessun OCR service** (port 8001 libero)
- **Nessuna API applicativa** (inventory, recipes, documents, labels)
- **Nessuna migrazione dati aziendali** da IndexedDB a PostgreSQL
- **Nessuna modifica automatica** a router, DNS, firewall
- **Nessun backup automatico off-site**

---

## 2. Architettura

```
┌─────────────────────────────────────────────────────────────┐
│                        LAN HTTPS                             │
│  https://lab.azienda.it  (Cloudflare DNS → IP pubblico)      │
└─────────────────────────┬───────────────────────────────────┘
                          │ 443
                          ▼
┌─────────────────────────────────────────────────────────────┐
│                      nginx (port 443)                        │
│  - TLS termination (Let's Encrypt via Certbot DNS-01)       │
│  - Static frontend: / → /var/www/inventory/                 │
│  - API proxy: /api/ → http://127.0.0.1:8009                 │
│  - Health proxy: /health → http://127.0.0.1:8009/health     │
│  - Rate limit: /api/v1/auth/* (login, refresh, logout)      │
│  - Caching: hashed assets immutable, index.html/SW no-cache │
└─────────────────────────┬───────────────────────────────────┘
                          │ HTTP (interno)
                          ▼
┌─────────────────────────────────────────────────────────────┐
│                  Backend FastAPI (port 8009)                 │
│  - POST /api/v1/auth/login  → access_token + httpOnly cookie │
│  - GET  /api/v1/auth/me     → user + capabilities (memory)   │
│  - POST /api/v1/auth/refresh → rotated access_token + cookie │
│  - POST /api/v1/auth/logout  → revoca sessione corrente      │
│  - POST /api/v1/auth/logout-all → revoca tutte sessioni      │
│  - GET  /health             → {"status":"ok"}                │
│  - GET  /ready              → {"db":true,"ocr":false}        │
└─────────────────────────┬───────────────────────────────────┘
                          │ asyncpg
                          ▼
┌─────────────────────────────────────────────────────────────┐
│                  PostgreSQL (port 5432)                      │
│  - users, refresh_sessions, idempotency_keys,                │
│    unit_conversions (tabelle future M1+)                     │
└─────────────────────────────────────────────────────────────┘
```

### Flussi Chiave
| Flusso | Descrizione |
|--------|-------------|
| **Login** | `POST /api/v1/auth/login` → `access_token` (memoria React) + `refresh_token` (httpOnly Secure cookie, host-only, SameSite=Lax, 7 giorni) |
| **Auth state** | `GET /api/v1/auth/me` ogni 10 min (polling) + a ogni navigazione protetta |
| **Refresh** | Automatico prima scadenza (15 min) via `POST /api/v1/auth/refresh` (cookie) → nuovo access_token + cookie rotato |
| **Logout** | `POST /api/v1/auth/logout` → revoca sessione corrente, pulisce cookie |
| **Logout All** | `POST /api/v1/auth/logout-all` → revoca tutte sessioni utente, pulisce cookie |
| **Offline** | Event `offline`/`online` nativi browser → banner "Server non raggiungibile" in `AuthenticatedShell` |
| **Dexie** | Resta per pagine locali (inventory, recipes, documents, labels) — **non blocca** avvio auth |

---

## 3. Prerequisiti Operativi

| Prerequisito | Descrizione | Verifica |
|--------------|-------------|----------|
| **IP statico DHCP** | Server ha IP LAN fisso (es. 192.168.1.50) | `ip addr show` |
| **Override DNS router** | `lab.azienda.it` → IP LAN server | `nslookup lab.azienda.it` da client LAN |
| **Record Cloudflare/TXT** | Zone `azienda.it`, token con permessi `Zone:Read`, `DNS:Edit` | `dig TXT _acme-challenge.lab.azienda.it` |
| **Token Cloudflare** | Salvato in `/etc/certbot/cloudflare.ini` (chmod 600) | File esiste, solo root leggibile |
| **Firewall LAN → 443** | Porta 443 aperta da subnet LAN (es. 192.168.1.0/24) | `ufw status` o `iptables -L` |
| **Nessuna modifica auto** | Installer **NON** tocca router/DNS/firewall | Verifica manuale post-install |

> ⚠️ **Importante**: L'installer richiede conferma manuale per ogni passo critico. Nessuna azione automatica su infrastruttura di rete.

---

## 4. Installazione

### Dry-run (Obbligatorio Prima di --apply)
```bash
./scripts/install-m1b.sh --dry-run
```

**Output atteso**:
```
=== M1B-A Installer — Dry Run ===
[✓] OS: Ubuntu 22.04/24.04
[✓] Root/sudo disponibile
[✓] Pacchetti richiesti installati (nginx, postgresql, certbot, python3-certbot-dns-cloudflare, ...)
[✓] PostgreSQL attivo e accessibile
[✓] nginx installato e syntax OK
[✓] certbot e dns-cloudflare plugin packages installati
[✓] DNS locale lab.azienda.it risolve all'IP server LAN
[✓] Porta 443 disponibile
[✓] Certificato non ancora presente (verrà ottenuto durante --apply via Certbot DNS-01)
[✓] Percorsi mancanti (verranno creati durante --apply)
[✓] systemd unit templates presenti in repository

=== Installation Plan (--apply will execute) ===
[PLAN] 1. Create inventory user and directories
[PLAN] 2. Copy backend to /opt/inventory/backend
[PLAN] 3. Create Python venv and install dependencies
[PLAN] 4. Generate JWT_SECRET and POSTGRES_PASSWORD
[PLAN] 5. Write .env and .env.db (chmod 600)
[PLAN] 6. Run PostgreSQL user/db creation
[PLAN] 7. Run alembic migrations
[PLAN] 8. Create admin user (password via hidden input)
[PLAN] 9. Build frontend to /opt/inventory/frontend/dist
[PLAN] 10. Install nginx configs (inventory.conf, limits.conf)
[PLAN] 11. Install systemd units (inventory-backend, certbot-renewal)
[PLAN] 12. Configure certbot Cloudflare credentials (chmod 600)
[PLAN] 13. Obtain Let's Encrypt certificate via DNS-01 (creates temporary TXT record via Cloudflare API)
[PLAN] 14. Enable and start services (postgresql, inventory-backend, nginx, certbot.timer)
[PLAN] 15. Run status-m1b.sh verification

No changes to: router DNS, firewall, OCR, application APIs, business data

⚠️  NON ESEGUITO (read-only): usa --apply per procedere (richiede conferma esplicita 'yes')
```

### Quando usare --apply
```bash
# Solo dopo aver verificato TUTTI i check del dry-run
./scripts/install-m1b.sh --apply
```

### Cosa NON fa l'installer
- ❌ Non modifica router/DNS/firewall
- ❌ Non richiede certificati reali in dry-run
- ❌ Non avvia servizi in dry-run
- ❌ Non migra dati
- ❌ Non configura OCR service

### Cosa richiede conferma manuale
- Password admin PostgreSQL (input nascosto)
- Token Cloudflare (input nascosto, mai stampato)
- Generazione JWT_SECRET / DB_PASSWORD (conferma sovrascrittura)
- Avvio servizi systemd
- Ricarica nginx

---

## 5. Operazioni Quotidiane

### Status Completo
```bash
./scripts/status-m1b.sh
```
Output: stato systemd, porte, certificato, DB, spazio disco, ultime backup.

### Backend
```bash
# Stato
systemctl status inventory-backend

# Log live
journalctl -u inventory-backend -f

# Log ultimi 100 righe
journalctl -u inventory-backend -n 100

# Riavvio
systemctl restart inventory-backend
```

### nginx
```bash
# Stato
systemctl status nginx

# Test config
nginx -t

# Riavvio (graceful)
systemctl reload nginx

# Log access/error
tail -f /var/log/nginx/inventory-access.log
tail -f /var/log/nginx/inventory-error.log
```

### Verifica Health/Ready
```bash
# Locale (bypass nginx)
curl -s http://127.0.0.1:8009/health
curl -s http://127.0.0.1:8009/ready

# Tramite nginx (produzione)
curl -s https://lab.azienda.it/health
curl -s https://lab.azienda.it/ready
```

**Atteso**:
- `/health` → `200 {"status":"ok"}`
- `/ready` → `200 {"db":true,"ocr":false}` se il DB risponde (OCR non in M1B-A); **`503 {"db":false,...}`** se il DB non risponde (PR-10a): usarlo come healthcheck di prontezza

---

## 6. Backup

> **Stack Compose (PR-10c)**: backup notturno di DB e upload, retention 14 + 8, copia fuori sede,
> restore (`--check`, `--target-db`, `--replace-live`), prova mensile e RPO/RTO sono in
> [`docs/release/lan-install.md`](release/lan-install.md) §8. Questa sezione descrive
> `backup-m1b.sh` dell'installazione sull'host (M1B-A), che non salva gli upload e produce un
> dump SQL compresso (`.sql.gz`), non il formato `-Fc` indicato sotto (audit D16).

### Esecuzione
```bash
./scripts/backup-m1b.sh
```

### Cosa include
- `pg_dump -Fc` database `inventory` → `/var/backups/inventory/inventory-YYYYMMDD-HHMM.dump`
- `rsync -a /var/www/inventory/ /var/backups/inventory/frontend-YYYYMMDD-HHMM/` (asset statici)
- Metadati: `backup-meta-YYYYMMDD-HHMM.json` (timestamp, size, checksum)

### Dove sono i backup
```
/var/backups/inventory/
├── inventory-20261015-020000.dump
├── inventory-20261016-020000.dump
├── frontend-20261015-020000/
├── frontend-20261016-020000/
└── backup-meta-*.json
```

### Retention
- Default: **7 giorni** (configurabile in `/etc/inventory/backup.conf`)
- Verifica dimensione: `du -sh /var/backups/inventory/`

### Restore (Concettuale — NO comandi distruttivi automatici)
```bash
# 1. Arresta backend
systemctl stop inventory-backend

# 2. Ripristina DB (manuale, conferma richiesta)
pg_restore -d inventory /var/backups/inventory/inventory-20261016-020000.dump

# 3. Ripristina frontend (opzionale)
rsync -a /var/backups/inventory/frontend-20261016-020000/ /var/www/inventory/

# 4. Riavvia backend
systemctl start inventory-backend

# 5. Verifica
./scripts/status-m1b.sh
```

> ⚠️ **Mai** usare `pg_restore --clean --if-exists` senza conferma esplicita. Il backup script include solo `pg_dump` e `rsync`, nessun comando distruttivo.

---

## 7. Rotazione Segreti

### Esecuzione
```bash
./scripts/rotate-secrets.sh
```

### Regola JWT_SECRET (PR-4, audit D12)
Fuori dall'ambiente `test` il backend **rifiuta l'avvio** se `JWT_SECRET` è vuoto o più corto di **32 caratteri** (messaggio `JWT_SECRET mancante o troppo corto ...`, il valore non viene mai stampato). `install-m1b.sh` e `rotate-secrets.sh` generano 64 caratteri (`openssl rand -base64 48`); per generarne uno a mano: `openssl rand -hex 32`. Il lifecycle E2E applica la stessa regola a `E2E_JWT_SECRET` (generato da `e2e:env:up` con 48 caratteri).

### Schema DB solo via Alembic (PR-4, audit D11)
All'avvio il backend **non crea più le tabelle** (`create_all` rimosso). Lo schema si crea e si aggiorna solo con `alembic upgrade head` (in produzione prima di riavviare il backend; in E2E lo fa `npm run e2e:start`). Se la revisione del DB non è l'ultima, il backend parte comunque e scrive nel log un avviso `Schema DB alla revisione ...` o `Schema DB non inizializzato con Alembic ...`.

### Upgrade alla migrazione 012: vincoli DB (PR-9, audit D08)
La 012 aggiunge vincoli (lotti univoci per prodotto, SKU univoco se valorizzato, quantità dei movimenti > 0, tipo `IN`/`OUT`, quantità dei lotti ≥ 0, stati dei documenti noti) e porta le quantità a `numeric(14,3)`. **Non corregge né cancella dati**: se trova righe che violano i vincoli si ferma con `Migrazione 012 interrotta: ... (chiave=conteggio, ...)` e il DB resta alla 011 (DDL transazionale). Procedura, su **demo e produzione**, nell'ordine:

1. **Backup** prima di tutto: `./scripts/backup-m1b.sh` (§6), e verifica che il file `.dump` esista.
2. **Controllo dati in sola lettura** (solo SELECT in una transazione READ ONLY, nessuna modifica), con l'ambiente del backend (`DATABASE_URL` del DB da aggiornare):
   ```bash
   cd backend && .venv/bin/python -m app.cli check-data
   ```
   Stampa, per ogni vincolo, il numero di violazioni e fino a 10 id di esempio, più i valori presenti di `documents.status` e `movements.type`; nessun host, utente o password. Exit 0 = pulito, 1 = violazioni, 2 = errore di connessione. In E2E: `npm run e2e:db:check` (solo `inventory_e2e`, porta 55433).
3. **Se ci sono violazioni**: non lanciare l'upgrade. Correggi i dati a mano, con le decisioni di chi conosce il magazzino (es. quale dei due lotti duplicati tenere, che SKU dare ai prodotti doppi), poi ripeti il passo 2 finché l'esito è "nessuna violazione".
4. **Upgrade**: `systemctl stop inventory-backend`, `cd backend && .venv/bin/alembic upgrade head`, `systemctl start inventory-backend`; controlla `./scripts/status-m1b.sh` e che il log non riporti l'avviso di schema non aggiornato.
5. **Rollback**: `cd backend && .venv/bin/alembic downgrade 011_review_document_fields` toglie i vincoli e riporta le quantità a `double precision` senza perdere righe (i valori restano quelli a 3 decimali); in alternativa il `pg_restore` del backup del passo 1 (§6). Dopo il downgrade va rimesso in esercizio il backend della versione precedente.

Effetti visibili dopo l'upgrade: duplicati di lotto o SKU via API → 409 (prima venivano creati); quantità con più di 3 decimali → 422; la quantità di un lotto con movimenti non si modifica più (409 `lot_quantity_locked`). Contratti: `docs/documents-api-contract.md` §7.

### Differenza JWT vs PostgreSQL
| Segreto | Impatto | Rotazione |
|---------|---------|-----------|
| **JWT_SECRET** | Invalida **tutti** access_token e refresh_token esistenti → **tutti gli utenti sloggati** | Genera nuovo, aggiorna `/etc/inventory/backend.env`, riavvia backend |
| **DB_PASSWORD** | Solo connessione backend→PostgreSQL → backend non riparte finché non aggiornato | Genera nuovo, aggiorna `/etc/inventory/backend.env` E utente PostgreSQL, riavvia backend |

### Impatto Sessioni
- **JWT_SECRET rotato**: Tutte le sessioni attive diventano invalide. Utenti devono rifare login.
- **DB_PASSWORD rotato**: Nessun impatto su sessioni esistenti (cookie JWT validi), ma backend non si connette a DB finché non riavviato.

### Conferme Richieste
- Input nascosto per nuovo JWT_SECRET / DB_PASSWORD
- Conferma "Sì, invalida tutte le sessioni" per JWT_SECRET
- Conferma "Sì, aggiorna password DB e riavvia backend" per DB_PASSWORD

### Mai Stampare Segreti
- Script usa `read -s` per input password
- Output mostra solo `***` o hash
- Log systemd **non** contengono segreti

---

## 8. Rinnovo Certificati

### Certbot Timer (Automatico)
```bash
# Verifica timer attivo
systemctl list-timers | grep certbot

# Output atteso:
# Fri 2026-10-17 03:15:00  12h left  certbot-renewal.timer  certbot-renewal.service
```

### Dry-run Manuale
```bash
certbot renew --dry-run
```
**Atteso**: `Cert not due for renewal, but simulating renewal...` + `Congratulations, all renewals succeeded.`

### Hook nginx Reload
File: `/etc/letsencrypt/renewal-hooks/deploy/nginx-reload.sh`
```bash
#!/bin/bash
systemctl reload nginx
```
Eseguito **automaticamente** da certbot dopo rinnovo riuscito.

### Verifica Scadenza
```bash
# Certificato attuale
openssl x509 -in /etc/letsencrypt/live/lab.azienda.it/fullchain.pem -text -noout | grep "Not After"

# Tutti i certificati
certbot certificates
```

### HSTS (Attivare SOLO Dopo Verifica)
1. Verifica certificato valido e rinnovo funziona (almeno 1 ciclo completato)
2. Aggiungi in nginx `inventory.conf`:
   ```nginx
   add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;
   ```
3. `nginx -t && systemctl reload nginx`
4. Verifica su [SSL Labs](https://www.ssllabs.com/ssltest/)

---

## 9. Test

| Suite | Comando | Cosa Copre | Cosa NON Copre |
|-------|---------|------------|----------------|
| **Backend** | `npm run e2e:backend:test` (DB `inventory_test` sul PostgreSQL E2E) oppure `cd backend && pytest -v` (testcontainers, serve Docker); in CI job `backend` | Auth, API applicative (prodotti, fornitori, lotti, movimenti, documenti, OCR simulato, inventario), integrità, avvio | OCR reale (coperto dall'E2E) |
| **Frontend Typecheck** | `npx tsc --noEmit` | Tipi TypeScript, import, props | Runtime behavior |
| **Frontend Quality** | `npm run quality` | Typecheck + unit tests (vitest) + build + PWA verify (9) | E2E, visual regression |
| **Frontend Build** | `npm run build` | Produzione bundle, PWA manifest, SW | Runtime su device reali |
| **E2E Auth** | `npm run test:e2e:auth` | **23 scenari**: login 3 ruoli, refresh, logout, logout-all, offline, protected routes, role-nav, error handling | API applicative, OCR, dati reali |
| **E2E stack (documenti incl. OCR reale)** | `npm run e2e:test` (o `npm run e2e:verify`) | Progetto `chromium-e2e`: auth/catalogo, lotti, movimenti, giacenza, upload → OCR → review → create-lots | Flusso OCR legacy in-browser (rimosso in PR-7, audit D07) |

### Runtime e dipendenze del backend (PR-11, audit D27, D28)
- **Python 3.12** nell'immagine del backend (`deploy/lan/backend.Dockerfile`) e nei job CI
  `backend` e `migrations`. Le versioni corrette di FastAPI, starlette, uvicorn e
  python-multipart non supportano più Python 3.9.
- **Lockfile**: `backend/requirements.txt` elenca le dipendenze dirette; `backend/requirements.lock`
  fissa tutte le versioni, indirette comprese, e si usa come vincolo:
  `pip install -r requirements.txt -c requirements.lock`. Per aggiornare una dipendenza:
  1. modificarla in `requirements.txt`;
  2. `scripts/backend-lock.sh` (rigenera il lockfile in un container Python 3.12);
  3. `scripts/backend-audit.sh` (coerenza tra i due file e pip-audit, anche nel job CI `deps-audit`);
  4. `npm run e2e:venv` e `npm run e2e:verify`.
- **Eccezioni di pip-audit** in `backend/audit-ignore.txt`, ognuna con il motivo: oggi i due avvisi
  di python-jose 3.5.0 ed ecdsa, senza versione corretta e non sfruttabili qui (HS256 con
  algoritmo fissato e segreto simmetrico, nessuna firma ECDSA). Vanno riviste a ogni aggiornamento.
- **Venv dello stack E2E**: `backend/.venv-e2e` (Python >= 3.11, creato e aggiornato con
  `npm run e2e:venv`, escluso da git). Il lifecycle lo usa quando esiste; `npm run e2e:status`
  mostra quale venv è in uso. `backend/.venv` (Python 3.9 della demo) resta con le vecchie
  versioni finché non lo si aggiorna: il codice del backend resta compatibile con entrambi.
- **Password**: hash bcrypt diretto, senza passlib, con costo `BCRYPT_ROUNDS` (default 12). Gli hash
  esistenti restano validi; come prima contano solo i primi 72 byte della password.
- **Login falliti** (D28), contati in memoria in ogni worker:
  - al massimo `LOGIN_MAX_FAILURES_PER_USER` (default 10) per coppia IP e utente;
  - al massimo `LOGIN_MAX_FAILURES_PER_IP` (default 50) per IP;
  - finestra di `LOGIN_FAILURE_WINDOW_SECONDS` (default 900).
  - Oltre il limite il login risponde **429** con `Retry-After`, anche con la password giusta.
  - Un login riuscito azzera la coppia.
  - Un riavvio del backend azzera tutto.
  - Dietro nginx l'IP è `$remote_addr`: nginx non inoltra più la catena `X-Forwarded-For` del client.
- **Refresh da più schede**: un refresh token appena ruotato, ripresentato entro
  `REFRESH_REUSE_GRACE_SECONDS` (default 30) dalla prima rotazione, viene accettato senza revocare
  tutte le sessioni. Oltre quel tempo la reuse detection revoca tutto come prima.

### Database dei test backend (PR-8, audit A04)
- pytest accetta **solo** un database chiamato `inventory_test` (guardia in `backend/tests/conftest.py`): mai `inventory_e2e`, demo o produzione.
- Lo schema si crea con `alembic upgrade head` una volta per sessione; prima di ogni test le tabelle applicative vengono svuotate (`TRUNCATE ... RESTART IDENTITY`), quindi ogni test parte da un DB vuoto e due esecuzioni consecutive danno lo stesso esito.
- In CI il job `backend` usa un PostgreSQL di servizio con database `inventory_test`.

### Reset del DB E2E (audit A08)
`npm run e2e:db:reset -- --yes-reset-e2e` cancella e ricrea `inventory_e2e`, applica le migrazioni e crea solo l'utente admin E2E di `.env.e2e`. Rifiuta senza il flag, su un database diverso da `inventory_e2e`, su una porta diversa da 55433 e con lo stack acceso (prima `npm run e2e:stop`). Dopo il reset: `npm run e2e:start`. L'agente non lo esegue.

### Esecuzione Completa CI
```bash
# Backend
npm run e2e:backend:test   # oppure: cd backend && pytest -v (testcontainers)

# Frontend
cd ..
npx tsc --noEmit
npm run quality
npm run build
npm run test:e2e:auth
npm run e2e:verify
```

### E2E Auth con PostgreSQL Esterno (TEST_DATABASE_URL)
Se hai un PostgreSQL locale o di test accessibile, puoi evitare testcontainers
(utile in CI o ambienti senza Docker veloce):

```bash
# Imposta l'URL del PostgreSQL di test (database 'postgres' per connessione admin)
export TEST_DATABASE_URL="postgresql://<user>:<password>@127.0.0.1:5432/postgres"

# Esegui i test auth (crea DB temporaneo isolato, fa migrazioni, pulisce dopo)
npm run test:e2e:auth:external

# Oppure usa DATABASE_URL (stesso comportamento)
export DATABASE_URL="postgresql://<user>:<password>@127.0.0.1:5432/postgres"
npm run test:e2e:auth
```

**Comportamento**:
- `TEST_DATABASE_URL` ha priorità su `DATABASE_URL`
- Viene creato un database temporaneo `test_auth_<timestamp>_<random>`
- Migrazioni applicate sul DB temporaneo
- Utenti di test creati (admin, operatore, lettura)
- Backend avviato su porta dinamica libera
- **Pulizia automatica**: DB temporaneo droppato a fine test
- **MAI** usare un database di produzione per i test

---

## 10. Checklist Dispositivi

| Dispositivo / Browser | Login Admin | Login Operatore | Refresh Auto | Logout | Logout-All | PWA Install | Riavvio Backend | Aggiornamento PWA |
|----------------------|-------------|-----------------|--------------|--------|------------|-------------|-----------------|-------------------|
| iPhone Safari        | ☐           | ☐               | ☐            | ☐      | ☐          | ☐           | ☐               | ☐                 |
| Android Chrome       | ☐           | ☐               | ☐            | ☐      | ☐          | ☐           | ☐               | ☐                 |
| Desktop Chrome       | ☐           | ☐               | ☐            | ☐      | ☐          | ☐           | ☐               | ☐                 |
| Desktop Firefox      | ☐           | ☐               | ☐            | ☐      | ☐          | ☐           | ☐               | ☐                 |
| Desktop Safari       | ☐           | ☐               | ☐            | ☐      | ☐          | ☐           | ☐               | ☐                 |

### Procedura per Riga
1. Apri `https://lab.azienda.it/`
2. Login con credenziali ruolo
3. Naviga Inventario → verifica che mostri la giacenza dal server e nessun pulsante "+ Lotto" / "Modifica" / "Elimina" per nessun ruolo (sola lettura da PR-6); "Dettagli" mostra i lotti con giacenza
4. Attendi 20 min → verifica ancora loggato (refresh automatico)
5. Click "Esci" → verifica redirect a login
6. Login admin → Settings → "Esci da tutti i dispositivi" → conferma → verifica logout su **tutti** i device aperti
7. "Aggiungi a Home" / "Installa app" → verifica icona, splash, apertura standalone
8. `systemctl restart inventory-backend` → verifica recupero sessione (ancora loggato)
9. Deploy nuova versione → verifica prompt "Aggiornamento disponibile" → click → ricarica

---

## 11. Limiti M1B-A

| Limite | Descrizione | Workaround / Prossimo Step |
|--------|-------------|----------------------------|
| **Nessun OCR** | `/api/v1/ocr/extract` non esiste | M1B-B: deploy OCR service |
| **Nessun upload documenti** | Documents page usa IndexedDB locale | M1B-B: API documents + storage |
| **Nessuna API inventario** | CRUD lotti/movimenti solo locale | Superato: lotti e movimenti su PostgreSQL; Inventario in sola lettura via `GET /api/v1/inventory` (PR-6) |
| **Nessuna API ricette** | Preparazioni/etichette solo locali | M1B-B: API recipes |
| **Nessuna API etichette** | Stampa da IndexedDB | M1B-B: API labels |
| **Nessuna migrazione IndexedDB→PG** | Dati locali non sincronizzati | M1B-B: script migrazione |
| **Nessun multi-tenant** | Singola azienda/DB | M2+: organizations table |
| **Nessun backup off-site auto** | Solo locale `/var/backups` | M1B-B: rclone/S3 sync |

---

## 12. M1B-B — Roadmap (Solo Indicativa)

| Milestone | Obiettivo | Criteri Accettazione |
|-----------|-----------|---------------------|
| **M1B-B.1** | Schema esteso + API CRUD | `inventory_items`, `inventory_lots`, `movements`, `recipes`, `documents`, `labels` — OpenAPI v1 generato |
| **M1B-B.2** | Migrazione dati | Export IndexedDB → staging PG → riconciliazione → cutover DNS |
| **M1B-B.3** | Documents + OCR | Upload → OCR async → review → save → create-lots (atomico) |
| **M1B-B.4** | Inventory/Recipes/Labels API | CRUD completo, FEFO consumption, label preview/print |
| **M1B-B.5** | Test dati reali | Fatture reali, scenari concorrenza, disaster recovery |

> **Nota**: M1B-B richiede autorizzazione separata. Questo runbook non copre M1B-B.

---

## Appendice: Percorsi e File Chiave

| Componente | Percorso |
|------------|----------|
| Backend env | `/etc/inventory/backend.env` |
| Backend systemd | `/etc/systemd/system/inventory-backend.service` |
| nginx site | `/etc/nginx/sites-available/inventory` |
| nginx limits | `/etc/nginx/nginx.d/inventory-limits.conf` |
| Certbot cloudflare | `/etc/certbot/cloudflare.ini` (chmod 600) |
| Certbot hook | `/etc/letsencrypt/renewal-hooks/deploy/nginx-reload.sh` |
| Backup config | `/etc/inventory/backup.conf` |
| Scripts | `/usr/local/bin/install-m1b.sh`, `status-m1b.sh`, `backup-m1b.sh`, `rotate-secrets.sh` |
| Frontend build | `/var/www/inventory/` (servito da nginx) |
| Log backend | `journalctl -u inventory-backend` |
| Log nginx | `/var/log/nginx/inventory-*.log` |
| DB | `postgresql://inventory:****@127.0.0.1:5432/inventory` |

---

## Appendice: Ambienti

| Ambiente | Base URL | Backend | DB | Note |
|----------|----------|---------|-----|------|
| **Sviluppo** | `http://localhost:5173` | `http://localhost:8009` | Docker PG locale | Vite dev server + proxy |
| **Staging** | `https://lab-staging.azienda.it` | `https://lab-staging.azienda.it/api` | PG su server staging | Mirror produzione, dati test |
| **Produzione** | `https://lab.azienda.it` | `https://lab.azienda.it/api` | PG su server prod | **Solo questo runbook copre prod** |

---

---

## 13. Creazione utente amministratore (CLI)

Il backend espone un comando CLI per creare un utente nel database configurato,
con password inserita manualmente e mai stampata a video. Gli altri comandi (`list-users`,
`set-password`, `set-role`, `disable-user`, `enable-user`, D54) sono descritti in
[`release/lan-install.md`](release/lan-install.md) §6, Utenti.

### Comando

```bash
cd backend
.venv/bin/python -m app.cli create-user
```

### Comportamento

1. Chiede `email` (usata anche come username). Se l'utente esiste già lo dice ed esce con 1:
   password e ruolo restano quelli di prima.
2. Chiede il ruolo tra: `admin`, `operatore`, `lettura` (valgono anche `operator` e `viewer`).
3. Chiede `password` due volte con `getpass` (input nascosto, mai stampato). Senza un terminale
   (pipe, `ssh` senza `-t`) si rifiuta ed esce con 1: la password digitata si vedrebbe.
4. Verifica che le due password coincidano.
5. Valida la lunghezza minima della password (8 caratteri).
6. Hasha la password con bcrypt prima del salvataggio.
7. Crea l'utente nel database configurato (`settings.database_url`).
8. Restituisce exit code 0 se successo, 1 se errore, 2 se il database non risponde.

### Vincoli di sicurezza

- La password NON viene mai accettata da argomento CLI.
- La password NON viene mai stampata a video.
- Non vengono creati utenti demo né password di default.
- Ogni utente deve essere creato esplicitamente dall'operatore.

### Esempio di output

```
Email: admin@azienda.it
Ruolo (admin, operatore, lettura): admin
Password:
Conferma password:
Utente admin@azienda.it creato con ruolo admin.
```

### Test

```bash
npm run e2e:backend:test -- tests/test_cli.py
```

---

## 14. Demo mobile validata

URL locale: http://192.168.100.239:5173

- Backend: uvicorn app.main:app su 0.0.0.0:8009
- Database demo: Docker PostgreSQL su 127.0.0.1:55432
- Server demo: node scripts/serve-demo.mjs
- Admin: creato manualmente con `app.cli create-user`
- Test superati:
  - login
  - dashboard
  - refresh con sessione persistente
  - logout
  - nuovo login

Nessuna email, password, token o segreto inserito in questa sezione.

---

**Fine Runbook M1B-A**  
*Per modifiche: aggiorna questo file e `migration_analysis.md` sezione M1B-A. Non duplicare info in altri doc.*

---
## 15. Stack E2E Isolato (M1B-INFRA-E2E)

### Scopo

Stack isolato per test end-to-end autonomi, separato dai servizi demo e produzione:

| Service | Porta | Descrizione |
|---------|-------|-------------|
| PostgreSQL E2E | 55433 | Container `inventory-e2e-postgres`, db `inventory_e2e` |
| Backend E2E | 8010 | FastAPI uvicorn, tracciato da `scripts/e2e-lifecycle.mjs` |
| Frontend E2E | 5174 | Vite dev server, tracciato da `scripts/e2e-lifecycle.mjs` |

**Porte demo — fuori perimetro, NON toccare**: PostgreSQL demo 55432, backend demo 8009, frontend demo 5173.

### Comandi Lifecycle

| Comando | Descrizione |
|---------|-------------|
| `npm run e2e:env:up` | Crea ambiente E2E isolato (`.env.e2e`, container PG, DB, utente) |
| `npm run e2e:up` | Bootstrap a freddo idempotente (Docker solo verificato, `e2e:env:up` se manca l'ambiente, PG, OCR, migrazioni, backend, frontend) |
| `npm run e2e:start` | Avvia e verifica stack (PG 55433 + OCR 8008 + Backend 8010 + Frontend 5174); salva PID in `.e2e/state.json` |
| `npm run e2e:verify` | Verifica completa con tabella passo/esito/durata ed exit 0/1 |
| `npm run e2e:db:check` | Controllo dati in sola lettura su `inventory_e2e` (vincoli della migrazione 012): conteggi e id di esempio, exit 0 pulito / 1 violazioni (§7) |
| `npm run e2e:backend:migrate` | `alembic upgrade head` sul solo `inventory_e2e` (porta 55433), con la revisione prima e dopo |
| `npm run e2e:logs -- <backend\|frontend\|ocr> [-n N]` | Ultime N righe dei log, redatte |
| `npm run e2e:status` | Mostra stato e salute (`/health`, `/ready`, `/`) |
| `npm run e2e:restart` | Ferma e riavvia tutto lo stack |
| `npm run e2e:restart:backend` | Riavvia solo il backend tracciato |
| `npm run e2e:restart:frontend` | Riavvia solo il frontend tracciato |
| `npm run e2e:stop` | Ferma solo i processi tracciati (SIGTERM via Node) |
| `npm run e2e:test` | Avvia stack, verifica salute, esegue l'intero progetto `chromium-e2e` (stack resta attivo) |
| `npm run test:e2e:e2e` | Esegue solo Playwright (`playwright.e2e.config.ts`) contro lo stack già avviato |

### Regole di Gestione Processi

- I PID dei processi avviati dal lifecycle sono salvati in `.e2e/state.json` (nessun segreto).
- Solo i processi figli avviati dallo script possono essere terminati (`child.kill('SIGTERM')`).
- **Vietato** usare `pkill`, `killall` o shell `kill` per terminare processi E2E.
- Se una porta E2E è occupata da un processo **non tracciato**, non viene terminato: viene segnalato PID, porta e comando.
- `.e2e/state.json` non contiene credenziali, token o segreti.
- **Log**: backend e frontend scrivono direttamente (tramite fd) su `tmp/e2e-logs/backend.txt` e `tmp/e2e-logs/frontend.txt` in append (marcatore a ogni avvio, file azzerato oltre 5 MB, così un riavvio durante la suite non perde righe); i figli sono `detached` + `unref` e non dipendono più dalle pipe del processo lifecycle (causa probabile delle cadute del frontend, audit A05). Leggerli con `npm run e2e:logs`, che redige i segreti; il log OCR viene da `docker logs` ed è salvato redatto in `tmp/e2e-logs/ocr.txt`.
- **OCR**: `e2e:start`/`e2e:up` verificano `http://127.0.0.1:8008/health`; se il servizio è giù eseguono `docker start invapp-ocr-service` o, se il container non esiste, `docker compose up -d` in `../invapp-ocr-service` (`E2E_OCR_REPO_DIR` per un altro percorso) e attendono fino a 180 s. `E2E_SKIP_OCR=1` salta il controllo (la spec `documents-create-lots` fallirà).
- **Docker spento**: `e2e:up` si ferma con un messaggio; avviare Docker Desktop a mano e rilanciare.

### Esecuzione Test

> Lo stack E2E si testa **solo** con `playwright.e2e.config.ts`: nessun `webServer`, nessuna porta demo. `playwright.config.ts` avvia sempre `npm run dev` sulla porta demo 5173 e serve solo ai progetti OCR/auth legacy.

```bash
# Avvia stack ed esegue test E2E (stack rimane attivo)
npm run e2e:test

# Oppure: avvia stack manualmente, poi esegui Playwright
npm run e2e:start
npm run test:e2e:e2e

# Una sola spec
npx playwright test --config playwright.e2e.config.ts tests/e2e/lots.spec.ts

# Ferma stack
npm run e2e:stop
```