# Rilascio in LAN — progettazione (PR-10, fase 0)

Stato: **approvata dall'utente il 2026-12-08: opzione A (Docker Compose) con tutti i default di §5**.
L'implementazione segue il piano di §6, una PR alla volta: PR-10a (prerequisiti applicativi), PR-10b (Compose, immagini, `lan-install.sh`) e PR-10c (backup e restore) sono unite; PR-10d (update, rollback, stato) è in revisione. Installazione, esercizio, backup e update sono descritti nella guida operativa [`lan-install.md`](lan-install.md). Riferimenti
del debito: audit `docs/audit/product-audit.md`, voci D16-D19, D23, D24, D26 e decisioni Q5-Q8, Q10.

Obiettivo: far girare l'app (frontend PWA, backend FastAPI, PostgreSQL, servizio OCR) su un
server della rete di un piccolo laboratorio, con avvio automatico, segreti gestiti, migrazioni
all'aggiornamento, backup provati, aggiornamento e rollback ripetibili, log e healthcheck.

---

## 1. Stato attuale

### 1.1 Come si avvia oggi lo stack

| Componente | Demo LAN (questa macchina) | Stack E2E | Produzione prevista (installer M1B-A) |
|---|---|---|---|
| Frontend | `npm run build` + `scripts/serve-demo.mjs` su `0.0.0.0:5173` (statici + proxy `/api` verso 8009) | Vite dev su 5174 (`e2e-lifecycle.mjs`) | `dist/` servito da nginx (`nginx/inventory.conf`, root `/opt/inventory/frontend/dist`) |
| Backend | uvicorn su 8009, avviato a mano | uvicorn su 8010, figlio tracciato del lifecycle | systemd `systemd/inventory-backend.service` (uvicorn `127.0.0.1:8009`, `Restart=on-failure`, hardening) |
| PostgreSQL | container Docker su 55432 | container `inventory-e2e-postgres` su 55433 | pacchetto `postgresql` dell'host |
| OCR | container `invapp-ocr-service` su 8008 (repo separato `../invapp-ocr-service`, `docker compose`) | stesso container (`ensureOcr`) | **assente** (D23): l'installer punta a `127.0.0.1:8001`, il servizio ascolta su 8008 |
| HTTPS | no (HTTP in LAN) | no | nginx + Let's Encrypt DNS-01 Cloudflare (`certbot`, `systemd/certbot-renewal-hook.sh`), dominio fisso `lab.azienda.it` |
| Migrazioni | `alembic upgrade head` a mano | automatiche in `e2e:start`/`e2e:up` | a mano (runbook-m1b §7) |
| Backup | nessuno | — (DB effimero, `e2e:db:reset`) | `scripts/backup-m1b.sh` (`pg_dump` → `.sql.gz`, retention 7 giorni), non pianificato |

### 1.2 Cosa è manuale o rotto oggi

- **Installer** `scripts/install-m1b.sh` (D19): `DATABASE_URL` con `${POSTGRES_PASSWORD}` scritto
  letterale (non espanso) in `.env`; crea `/opt/inventory/backend` vuota e vi esegue
  `pip install -r requirements.txt` e, in `/opt/inventory/frontend`, `npm ci && npm run build`
  senza copiare prima il codice; crea l'admin interpolando la password in uno script Python;
  dominio fisso `lab.azienda.it`; `COOKIE_SECURE=true` (funziona solo in HTTPS); OCR sulla
  porta sbagliata. Non è mai stato eseguito su una macchina pulita.
- **Upload** (D17): salvati in `backend/app/api/uploads`, dentro il codice; un aggiornamento
  che sostituisce la cartella del codice li perderebbe. Non c'è `UPLOAD_DIR`.
- **nginx** (D18): manca `client_max_body_size`, quindi il limite resta 1 MB contro i 50 MB
  del backend: foto e PDF dei documenti sarebbero rifiutati con 413.
- **Backup** (D16): `backup-m1b.sh` non salva gli upload, non è pianificato, il runbook descrive
  un restore `pg_restore -Fc` mentre lo script produce SQL compresso; nessun restore mai provato.
- **Aggiornamento** (D24): nessuno script; nessun tag di rilascio; rollback non definito.
- **Healthcheck** (D26): `/health` risponde sempre 200; `/ready` restituisce `{"db": bool,
  "ocr": bool}` con **200 anche quando il DB è giù**, quindi non è usabile come probe.
- **OCR** (D20-D23): esiste solo come immagine Docker (≈ 2,2 GB, limite 4 GB di RAM), build
  dal repo locale non versionato in git, pubblicato su `0.0.0.0:8008` senza autenticazione.
- **Runtime** (D27): Python 3.9 (fuori supporto); aggiornato a 3.12 in PR-11 (immagine e CI).
- **Segreti**: `JWT_SECRET` ≥ 32 caratteri è già imposto all'avvio (PR-4, runbook-m1b §7);
  `scripts/rotate-secrets.sh` esiste ma presuppone il layout dell'installer.

Cose già pronte e riusabili: la unit systemd del backend, la configurazione nginx (cache del
service worker, rate limit su login), il controllo `JWT_SECRET`, le migrazioni solo Alembic
con il controllo dati `python -m app.cli check-data` (PR-9), `python -m app.cli create-user`
per il primo admin, il job CI `migrations`.

---

## 2. Requisiti del rilascio in LAN

| # | Requisito | Criterio di accettazione |
|---|---|---|
| R1 | Avvio e riavvio automatici | Dopo il riavvio del server l'app risponde senza interventi; un processo che termina riparte da solo |
| R2 | Trasporto | HTTPS con certificato accettato dai dispositivi del laboratorio, oppure HTTP in LAN per scelta esplicita (§3) |
| R3 | Segreti | `JWT_SECRET` (≥ 32 caratteri) e password DB generati all'installazione, file con permessi 600, mai in git né nei log; rotazione documentata |
| R4 | Migrazioni all'update | Backup, `check-data`, `alembic upgrade head` prima di avviare la nuova versione; se `check-data` o la migrazione falliscono, resta in esercizio la versione precedente |
| R5 | Backup e ripristino | Dump del DB **e** degli upload, pianificato, con retention e copia fuori dal server; restore provato in automazione su un DB usa e getta |
| R6 | Aggiornamento e rollback | Un comando aggiorna a un tag; un comando torna al tag precedente (codice + schema con `alembic downgrade`, o restore del backup se il downgrade non è sicuro) |
| R7 | Log | Log di backend, nginx e OCR consultabili con un comando, con rotazione; nessun segreto nei log |
| R8 | Healthcheck | `/health` (vivo) e `/ready` con **503** se il DB non risponde; stato complessivo con un comando |
| R9 | Upload | Upload fino a 50 MB attraverso il reverse proxy; file fuori dal codice (`UPLOAD_DIR`) |
| R10 | OCR | Raggiungibile solo dal backend (nessuna porta pubblicata in LAN) |
| R11 | Verificabilità | Installazione, update, rollback e restore provabili su questa macchina senza toccare demo (55432/8009/5173) né E2E (55433/8010/5174/8008) |

Prerequisiti applicativi comuni alle due opzioni (indipendenti dal packaging): `UPLOAD_DIR`
configurabile (D17), `/ready` → 503 (D26), `client_max_body_size 50m` e timeout del proxy
maggiori del timeout OCR di 60 s (D18).

---

## 3. HTTPS o HTTP in LAN

| | HTTP in LAN | HTTPS, CA pubblica (Let's Encrypt DNS-01) | HTTPS, CA interna |
|---|---|---|---|
| Service worker / PWA installabile | **No**: i browser registrano il service worker solo in un contesto sicuro (HTTPS o `localhost`); niente modalità offline né aggiornamenti dell'app gestiti (`UpdatePrompt`), niente installazione | Sì | Sì, se la radice della CA è installata e fidata su ogni dispositivo |
| Cookie di sessione | Serve `COOKIE_SECURE=false` | `COOKIE_SECURE=true` (default) | `COOKIE_SECURE=true` |
| Riservatezza | Password e token in chiaro sulla rete (Wi-Fi del laboratorio) | Cifrato | Cifrato |
| Prerequisiti | Nessuno | Un dominio dell'azienda con DNS gestito via API (oggi: Cloudflare); il nome può risolvere a un IP privato | Generare una CA, installare la radice su PC, tablet e telefoni (su iOS: profilo + attivazione manuale della fiducia) |
| Rinnovo | — | Automatico ogni 60-90 giorni (`certbot`, già previsto) | Manuale o automatico, a seconda della CA; scadenza della radice da pianificare |
| Effort | Minimo | Basso se il dominio esiste (configurazione nginx e certbot già presenti) | Medio, e ricade su ogni nuovo dispositivo |

Raccomandazione: **HTTPS**. L'app è una PWA e senza contesto sicuro perde service worker e
installazione; inoltre le credenziali viaggerebbero in chiaro. Con un dominio aziendale su
DNS gestito, Let's Encrypt DNS-01 è la scelta più semplice da mantenere; senza dominio, CA
interna. HTTP solo come ripiego esplicito e temporaneo, documentando le funzioni perse.

---

## 4. Opzioni di packaging

### Opzione A — Docker Compose completo

Un progetto Compose con quattro servizi su una rete interna: `db` (postgres:16-alpine, volume
dati), `backend` (immagine costruita dal repo: Python come in CI, `alembic` + uvicorn, volume
`uploads`), `web` (nginx con il `dist/` del frontend copiato nell'immagine in una build
multi-stage, certificati montati), `ocr` (immagine del repo OCR con un tag, **nessuna porta
pubblicata**). Solo `web` pubblica 443 (ed eventualmente 80 per il redirect). `restart:
unless-stopped` e healthcheck per ogni servizio; il demone Docker parte all'avvio del server.

- **Aggiornamento**: `scripts/update.sh <tag>` → backup (DB + upload) → build o pull delle
  immagini del tag → `check-data` e `alembic upgrade head` in un container una tantum →
  `docker compose up -d` → attesa di `/ready` = 200. Se uno dei passi fallisce, i container
  della versione precedente restano su.
- **Rollback**: riavvio con il tag precedente; se lo schema è cambiato, `alembic downgrade`
  alla revisione del tag precedente (le migrazioni sono reversibili e provate in CI), oppure
  restore del backup preso dall'update.
- **Backup**: container o timer dell'host che esegue `pg_dump -Fc` nel servizio `db` e archivia
  il volume `uploads`; copia fuori dal server (Q-L5).
- **Log**: `docker compose logs`, driver `json-file` con rotazione (`max-size`, `max-file`).

| Voce | Valutazione |
|---|---|
| Costo | Docker Engine sul server (gratuito su Linux). Disco: ≈ 3 GB di immagini (OCR ≈ 2,2 GB) |
| Rischi | Serve un minimo di competenza Docker per l'operatore (mitigato da script `update`/`status`/`backup`); immagine OCR costruita da un repo non versionato (D22: va prima taggata); volumi da non cancellare per errore (`docker compose down -v`); su Docker Desktop (macOS/Windows) l'avvio automatico dipende dall'utente loggato, quindi server Linux |
| Effort | 4 PR, 6-7 giorni (§6) |
| Pro | Stesso modello dello stack E2E (PG e OCR sono già container); runtime Python fissato nell'immagine (allinea PR-11); rollback per tag; isolamento delle porte; **provabile su questa macchina** con un progetto Compose separato |
| Contro | Nuovi file di packaging (Dockerfile backend e web, `compose.yaml`) da mantenere; build dell'immagine OCR lenta la prima volta |

### Opzione B — Servizi sull'host (systemd)

Si completa l'installer M1B-A: PostgreSQL e nginx da pacchetti Debian/Ubuntu, backend in un
virtualenv sotto `/opt/inventory/releases/<tag>` con symlink `current`, unit systemd esistente
(corretta), frontend `dist/` sotto nginx. L'OCR esiste solo come immagine Docker (dipendenze
PaddleOCR), quindi resta comunque un container con `restart: unless-stopped` legato a
`127.0.0.1`: l'opzione B è in pratica ibrida.

- **Aggiornamento**: `scripts/update.sh <tag>` → backup → checkout/estrazione del tag in una
  nuova cartella `releases/<tag>` → venv e `pip install` → `npm ci && npm run build` (o
  artefatto della CI) → `check-data` + `alembic upgrade head` → cambio del symlink →
  `systemctl restart inventory-backend` e `nginx -s reload`.
- **Rollback**: symlink alla release precedente + `alembic downgrade`, o restore.
- **Backup**: `backup-m1b.sh` corretto (formato, upload) + timer systemd.
- **Log**: journald (`journalctl -u inventory-backend`), log di nginx con logrotate.

| Voce | Valutazione |
|---|---|
| Costo | Nessun componente nuovo per backend e frontend; Docker comunque necessario per l'OCR; toolchain sul server (Python della versione giusta, Node per la build o artefatto CI) |
| Rischi | Python di sistema diverso da quello di sviluppo (Ubuntu 24.04 ha 3.12, il backend gira su 3.9 fino a PR-11); drift tra ambienti; installer da riscrivere in buona parte (D19); due meccanismi di processo (systemd + Docker); update più fragile (pip sul server, build Node sul server) |
| Effort | 4-5 PR, 7-9 giorni |
| Pro | Riusa unit systemd, nginx, certbot e runbook esistenti; log in journald; meno RAM e disco per backend e DB |
| Contro | **Non provabile su questa macchina** senza una VM Linux con systemd (macOS non ha systemd): serve installare un hypervisor (UTM o Multipass), quindi nuovo software da approvare; più passi manuali per l'operatore |

### Raccomandazione (approvata)

**Opzione A (Docker Compose completo).** Motivi:

1. L'OCR richiede comunque Docker: con A c'è un solo meccanismo di processo, log e restart.
2. Il runtime è fissato nelle immagini e coincide con la CI (`python:3.9-slim-bookworm` al momento del design,
   aggiornato in PR-11 cambiando una riga): niente drift con il Python del server.
3. Update e rollback per tag immagine sono semplici e atomici; le migrazioni girano in un
   container una tantum prima dello switch, con `check-data` (PR-9) come guardia.
4. Si prova **su questa macchina** con un progetto Compose separato, porte dedicate e volumi
   propri, senza toccare demo ed E2E (§7.3); B richiede una VM.
5. Lo stack E2E usa già PostgreSQL e OCR in container: stesso modello mentale per chi lo cura.

Costo stimato: **4 PR, 6-7 giorni di lavoro** (§6), più il tempo dell'utente per le decisioni
di §5 e per la prova sul server reale.

---

## 5. Decisioni (default proposti, approvati)

Decisione dell'utente (2026-12-08): **si adottano tutti i default della colonna "Default proposto"**. I valori concreti che dipendono dall'ambiente (nome del dominio, IP del server, destinazione della copia dei backup) restano da fornire prima della prova sul server reale (PR-10b-PR-10d); fino ad allora le prove girano su questa macchina (§7.3).

| # | Domanda | Default proposto | Impatto se diverso |
|---|---|---|---|
| Q-L1 | Server: macchina dedicata, VM su un host esistente o NAS con Docker? Sistema operativo? | Mini PC o VM Linux **Ubuntu Server 24.04 LTS**, 4 vCPU, **8 GB RAM** (OCR 2-4 GB), 64 GB disco, alimentazione continua | Con 4 GB di RAM l'OCR va su un altro host; NAS: verificare il supporto Compose e la CPU (x86_64 consigliato per PaddleOCR) |
| Q-L2 | Indirizzo: IP fisso o nome? Dominio aziendale disponibile con DNS gestito via API? | Prenotazione DHCP (IP fisso) + nome `inventario.<dominio-aziendale>` risolto all'IP privato | Senza dominio: CA interna (Q-L3) e nome locale |
| Q-L3 | HTTPS: Let's Encrypt DNS-01, CA interna o HTTP? | **HTTPS con Let's Encrypt DNS-01** se Q-L2 dà un dominio con API DNS (oggi previsto Cloudflare); altrimenti CA interna | HTTP: niente PWA/offline, cookie non sicuri (§3) |
| Q-L4 | OCR sullo stesso host? Un'estrazione sincrona fino a 60 s è accettabile? | Sì, stesso host, rete interna Compose, nessuna porta pubblicata; 60 s accettabili per un documento alla volta | OCR su un altro host: URL e autenticazione tra host da progettare |
| Q-L5 | Backup: frequenza, retention, copia fuori dal server (dove)? RPO/RTO? | Ogni notte alle 02:00, **14 giornalieri + 8 settimanali**, DB + upload, copia su NAS o disco USB; RPO 24 h, RTO 1 h; prova di restore mensile automatica | RPO più basso: backup più frequenti o WAL archiving (più complesso) |
| Q-L6 | Numero di utenti e dispositivi contemporanei? | **≤ 10 utenti**, ≤ 5 contemporanei, una sede | Oltre: più worker uvicorn, OCR con coda; da rivalutare |
| Q-L7 | Come arrivano gli aggiornamenti: il server raggiunge GitHub e Docker Hub, o è isolato? Chi li esegue? | Il server ha accesso in uscita; un amministratore lancia `update.sh <tag>` via SSH dopo il merge su `main` e la creazione del tag | Server isolato: immagini esportate (`docker save`) e trasferite a mano |
| Q-L8 | Docker sul server è accettabile (prerequisito dell'opzione A)? | Sì, Docker Engine da repository ufficiale | No: opzione B (con OCR comunque da risolvere) |
| Q-L9 | Ordine PR-10 / PR-11 (Python 3.12, dipendenze): prima il rilascio o prima il runtime? | PR-10 con l'immagine `python:3.9-slim-bookworm` della CI; PR-11 cambia l'immagine base e le dipendenze | PR-11 prima: rilascio subito su 3.12, PR-10 slitta di 3-4 giorni |
| Q-L10 | Dati iniziali: si parte vuoti o si importano i dati della demo (55432)? | Si parte vuoti con il primo admin (`python -m app.cli create-user`); import della demo solo su richiesta, con `pg_dump` + `check-data` prima | Import: passo in più nel runbook, eseguito dall'utente (la demo non si tocca senza approvazione) |
| Q-L11 | Repo OCR: si può proporre `git init` e un tag d'immagine (Q7 dell'audit)? | Sì, proposta da eseguire nel repo OCR (fuori da questa PR): `git init`, tag `v0.1.0`, immagine `invapp-ocr-service:0.1.0` | Senza tag l'update non è riproducibile per l'OCR |

---

## 6. Piano di implementazione (opzione A)

I file nominati qui sotto nascono nelle PR indicate. PR-10b li ha messi sotto `deploy/lan/`
(`compose.yaml`, `backend.Dockerfile`, `web.Dockerfile`, configurazione nginx) e in `scripts/`
(`lan-install.sh`, il wrapper `lan-compose.sh`, lo smoke test `lan-smoke.mjs`); PR-10c ha aggiunto
`scripts/lan-backup.sh`, `scripts/lan-restore.sh`, `scripts/lan-backup-drill.sh` e
`scripts/lib/lan-backup-lib.sh`; PR-10d `scripts/lan-update.sh`, `scripts/lan-rollback.sh`,
`scripts/lan-status.sh`, `scripts/lan-update-drill.sh` e `scripts/lib/lan-release-lib.sh`.

| PR | Contenuto | Verifica | Stima |
|---|---|---|---|
| PR-10a | Prerequisiti applicativi: `UPLOAD_DIR` (D17, default compatibile con lo stato attuale), `/ready` → 503 se il DB è giù (D26), `client_max_body_size 50m` e timeout del proxy sul percorso documenti (D18); `.gitignore` degli upload | pytest (upload in `tmp_path`, `/ready` con DB spento simulato), e2e:verify | 1 giorno |
| PR-10b | Packaging: `Dockerfile` del backend, immagine `web` (build multi-stage del frontend + nginx), `compose.yaml` con `db`, `backend`, `web`, `ocr`, healthcheck e restart; `scripts/lan-install.sh` che genera i segreti (file 600) e crea il primo admin con `app.cli create-user` | Stack Compose di prova su questa macchina (§7.3): login, upload, OCR, create-lots, inventario | 2 giorni |
| PR-10c | Backup e restore: dump `-Fc` + archivio degli upload, retention (Q-L5), timer, `scripts/lan-restore.sh` su DB usa e getta; runbook-m1b §6 allineato | Restore automatico in un progetto Compose temporaneo con confronto dei conteggi | 1,5 giorni |
| PR-10d | Update e rollback: `scripts/lan-update.sh <tag>` (backup → `check-data` → migrazione in container una tantum → switch → attesa di `/ready`), `lan-rollback.sh`, `lan-status.sh`, tag di rilascio; runbook | Update da tag N a N+1 con una migrazione e rollback a N sullo stack di prova | 1,5 giorni |

Totale: **4 PR, 6-7 giorni**. L'installer M1B-A (`install-m1b.sh`) e la unit systemd restano
come riferimento finché A non è provata sul server reale, poi vanno marcati come obsoleti.
Il lavoro nel repo OCR (Q-L11, D20-D22) è separato (OCR-1).

### 6.1 Esito di PR-10b (prova su questa macchina, 2026-12-08)

Progetto `inventory-lan-test`, porte 8443/8088 solo su `127.0.0.1`, cartella di stato fuori dal
repository, certificato autofirmato; nessuna porta o container di demo ed E2E usato.

- `lan-install.sh` da zero e rieseguito due volte: impostazioni, segreti (600) e certificati
  riusati, mai rigenerati; `/ready` 200 attraverso nginx; solo `web` pubblica porte.
- `nginx -t` nel container `web`: configurazione valida (primo test reale della configurazione
  nginx di PR-10a e PR-10b).
- `lan-smoke.mjs` con la fixture OCR della E2E: 15/15 (health, ready, cache di `index.html` e
  `sw.js`, deep link, redirect HTTP → HTTPS, cookie `Secure`/`HttpOnly`, upload da 20 MB,
  OCR sulla rete interna, review, create-lots, inventario, logout).
- UI con Chromium (Playwright) attraverso nginx: login, inventario, reload sul deep link.
- `down` e `up`: volumi conservati, stessi conteggi di lotti, documenti e upload, schema alla 012.
- `lan-compose.sh down -v` e `--volumes` rifiutati.
- Trovati e corretti durante la prova: `TRUSTED_HOSTS`/`CORS_ORIGINS` vanno passati come array
  JSON; il primo avvio dell'OCR scarica i modelli e supera l'healthcheck dell'immagine
  (start_period portato a 600 s, l'installazione non aspetta l'OCR). Difetto del servizio OCR
  (da OCR-1): se il download dei modelli si interrompe, l'OCR non riparte finché non si svuota il
  volume `ocr-models` (lan-install.md §7).
- Non provati qui: avvio automatico al boot e riavvio del demone Docker (richiedono il server
  Linux; il riavvio di Docker Desktop fermerebbe anche lo stack E2E), certificato Let's Encrypt
  reale, PWA installabile (richiede un certificato fidato).

### 6.2 Esito di PR-10c (backup e restore, 2026-12-08)

Decisione dell'utente su Q-L5/Q8 (2026-12-08): backup notturno di DB e upload, retention
**14 giornalieri + 8 settimanali**, restore provato; destinazione della copia fuori sede
**configurabile e non decisa** (variabile `LAN_BACKUP_COPY_DIR` verso una cartella locale o
montata, nessun NAS presunto); nessuna cifratura nuova, con l'avvertenza documentata che i backup
contengono dati personali e hash delle password. Gli script non contengono percorsi, server,
NAS o utenti fissi: l'app va distribuita a più aziende con infrastrutture diverse.

Scelte di implementazione (guida: [`lan-install.md`](lan-install.md) §8):

- Backup dall'host attraverso i container (`docker compose exec`): `pg_dump -Fc` sul socket del
  container `db` (nessuna password negli script o nei log), poi `tar` del volume `uploads`.
  Nessuno strumento PostgreSQL richiesto sull'host.
- Una cartella per backup con `MANIFEST` e `SHA256SUMS`, scritta in `.tmp-` e rinominata dopo la
  verifica (`pg_restore --list`, checksum, dimensioni); lock con `mkdir`, portabile.
- Retention e restore lavorano solo in cartelle con il marcatore `.lan-backups` e solo su
  sottocartelle con il nome atteso; il marcatore distingue anche una destinazione fuori sede
  non montata.
- Timer systemd (`<progetto>-backup.timer`, `Persistent=true`) con `OnFailure` che scrive un
  errore nel journal, più il file `BACKUP_FAILED`; cron documentato dove manca systemd.
- `lan-restore.sh` con modalità esplicita: `--check` (database temporaneo, poi cancellato),
  `--target-db` (nuovo database), `--replace-live` (sempre preceduto da un backup di sicurezza).

Prove su questa macchina (progetti `inventory-lan-drill`, usa e getta, senza porte pubblicate, e
`inventory-lan-test` di PR-10b; nessun contatto con demo ed E2E):

- `npm run test:scripts`: 33/33, di cui 19 nuovi su retention (14 + 8, nomi e percorsi estranei
  intatti, symlink, marcatore), lock, manifest e checksum, atomicità, errore di `pg_dump`, copia
  fuori sede non montata, rifiuti del restore, ordine backup di sicurezza → cancellazione, timer
  (installazione idempotente e rimozione).
- `scripts/lan-backup-drill.sh`: OK con i dati minimi (61 s in tutto) e con `--scale 2000`
  (6049 righe, 42 documenti, circa 40 MB di upload): backup 5 s, `--check` 3 s,
  `--replace-live` 17 s con backup di sicurezza, restore dopo la cancellazione del DB 5 s; righe
  per tabella, revisione Alembic (`012_db_constraints`) e sha256 di ogni upload identici;
  login, lettura del lotto e download dei documenti via API dopo il restore.
- Installazione di PR-10b esistente (`lan.conf` senza chiavi di backup): `lan-backup.sh` con i
  default (1,7 s), `lan-restore.sh latest --check` OK (2 s); `lan-install.sh` rieseguito:
  idempotente, segnala che manca systemd (macOS) e indica cron.
- Trovato con i test: con `set -e` e `pipefail` l'elenco dei backup usciva con errore se l'ultimo
  elemento non era un backup completo (corretto prima del commit). Il drill ha mostrato che dopo
  la perdita del DB il backend non va riavviato prima del restore (la migrazione fallirebbe):
  `--replace-live` riavvia solo i servizi che erano attivi.
- Non provati qui: timer e `OnFailure` con un systemd reale, montaggio di una destinazione di
  rete, restore su un server nuovo. Vanno provati sul server Linux reale.

### 6.3 Esito di PR-10d (update, rollback, stato, 2026-12-08)

Scelte di implementazione (guida: [`lan-install.md`](lan-install.md) §9):

- Una versione è un tag git annotato `vX.Y.Z` su `main`, che è anche il tag delle immagini.
  L'update gira dal checkout di esercizio: esporta il tag con `git archive`, costruisce le
  immagini mentre la versione in uso serve, poi backup, `check-data` con la nuova immagine, fermo
  di backend e web, migrazione in un container una tantum, switch (`LAN_IMAGE_TAG` in `lan.conf` e
  `git checkout --detach`) e attesa dei controlli di salute. Gli script si rieseguono da una
  copia temporanea, perché cambiano il checkout che li contiene.
- Le migrazioni Alembic girano in un'unica transazione (`env.py`): se una fallisce lo schema non
  cambia e l'update riavvia la versione precedente. Se la nuova versione non diventa sana,
  rollback automatico.
- Rollback di un passo (`release.previous`): solo switch se lo schema non è cambiato, altrimenti
  `alembic downgrade` con l'immagine nuova (dati conservati) o, con `--restore-backup`, restore del
  backup preso dall'update (dati successivi persi). Immagini mancanti ricostruite dal commit.
- `lan-status.sh` in sola lettura, con esito non zero sui problemi (anche scadenza del
  certificato e backup vecchi o falliti), per un controllo periodico.
- `lan-install.sh` usa come tag delle immagini il tag del checkout, se è esattamente su un tag.

Prove su questa macchina (repository temporaneo con tag locali e progetto
`inventory-lan-update-drill`, usa e getta; nessun contatto con demo, E2E e repository reale):

- `npm run test:scripts`: 48/48, di cui 15 nuovi su update (ordine dei passi, rifiuti prima di
  toccare qualcosa, `check-data` con violazioni, migrazione fallita, nuova versione non sana con e
  senza rollback automatico, stack con web e nginx), rollback (downgrade, downgrade fallito,
  `--restore-backup`, schema invariato, immagini mancanti, un passo solo), `lan.conf` e stato.
- `scripts/lan-update-drill.sh`: OK in 2 min 9 s (solo backend) e in 2 min 48 s con
  `--with-web` (nginx su `127.0.0.1:8445`). Update `drill-v1` → `drill-v2` con una migrazione:
  19-26 s in tutto, **servizio fermo 12-18 s**; update a `drill-v3` con migrazione che fallisce
  rifiutato, `drill-v2` resta in esercizio e lo schema non cambia; rollback con downgrade 14-22 s
  (dati scritti dopo l'update conservati, tabella e colonna di prova rimosse); rollback con
  `--restore-backup` 17-24 s (si torna ai dati del backup). Dopo ogni passo: tag, checkout,
  immagini, revisione Alembic, righe per tabella, login e lettura del lotto via API, `/ready`
  attraverso nginx.
- Trovato dalla CI: con le versioni recenti di Docker Compose la build passa da `bake`, che
  rifiuta di leggere un Dockerfile fuori dalla cartella corrente senza `--allow=fs.read`.
  `lan-compose.sh` ora lavora dalla radice del repository e update e rollback costruiscono
  dalla radice dell'albero esportato (in CI: update 12 s, fermo 10 s, rollback 10-11 s).
- Non provati qui: update da un tag pubblicato su `main` con il remote `origin`, server isolato
  (`docker save`/`load`), update con la build del frontend da zero sul server (nelle prove la cache
  di Docker l'ha resa immediata).

---

## 7. Rischi e passi di verifica

### 7.1 Opzione A

| Rischio | Mitigazione | Verifica |
|---|---|---|
| Perdita dei volumi (`down -v`, pulizia Docker) | Volumi con nome esplicito, script che non usano mai `-v`, backup fuori dal server | Restore provato (PR-10c) |
| Migrazione fallita durante l'update | `check-data` prima, migrazione in container separato, switch solo dopo il successo, DDL transazionale | Update di prova con dati che violano un vincolo: la versione precedente resta su |
| Immagine OCR non riproducibile | Tag d'immagine dal repo OCR versionato (Q-L11) | `docker image inspect` del tag nello stack |
| RAM insufficiente (OCR 2-4 GB) | Requisito Q-L1; limiti di memoria in Compose | Upload di un documento con lo stack di prova sotto carico |
| Certificati: scadenza o rinnovo fallito | Rinnovo automatico e controllo della scadenza in `lan-status.sh` | Dry-run del rinnovo (runbook-m1b §8) |
| Service worker che serve una versione vecchia dopo l'update | Cache headers già in `nginx/inventory.conf` (`sw.js`, `index.html` no-cache) | Update di prova: il browser mostra l'`UpdatePrompt` |

### 7.2 Opzione B

| Rischio | Mitigazione | Verifica |
|---|---|---|
| Python del server diverso da quello del backend | PR-11 prima, o Python dedicato (deadsnakes/uv) | Avvio del backend sulla VM |
| Installer non idempotente o rotto (D19) | Riscrittura con dry-run | Installazione su VM pulita, due volte |
| Build Node e `pip install` sul server falliscono offline | Artefatti della CI | Update con rete limitata |
| Due gestori di processo (systemd + Docker per l'OCR) | Runbook con entrambi | Riavvio del server: tutto riparte |

### 7.3 Cosa si può provare su questa macchina senza toccare la demo

- **Opzione A, sì**: un progetto Compose con nome dedicato (es. `-p inventory-lan-test`), volumi
  propri, **nessuna porta di PostgreSQL o OCR pubblicata**, solo `web` su porte libere e diverse
  da demo ed E2E (es. 8443 e 8088). Non usa i container `inventory-e2e-postgres` né
  `invapp-ocr-service`, né le porte 55432/8009/5173 (demo) e 55433/8010/5174/8008 (E2E).
  L'OCR di prova usa la stessa immagine con un altro nome di container, solo sulla rete
  interna (attenzione alla RAM: due OCR insieme richiedono fino a 8 GB). HTTPS di prova con un
  certificato autofirmato o di una CA locale, solo per la prova.
  Si possono provare: installazione da zero, login, upload fino a 50 MB, OCR, create-lots,
  inventario, backup, restore, update e rollback tra due tag, riavvio del demone Docker.
  Limite: su macOS Docker Desktop non riparte senza l'utente loggato, quindi l'avvio
  automatico al boot del server va provato sul server Linux reale.
- **Opzione B, no** su macOS (niente systemd): serve una VM Linux (UTM o Multipass), cioè
  software nuovo da installare solo con approvazione.
- **In ogni caso**: prima di applicare il rilascio a dati reali, `python -m app.cli check-data`
  sul DB di partenza (runbook-m1b §7) e un restore provato del backup.

---

## 8. Riferimenti

- Installer e script attuali: [`scripts/install-m1b.sh`](../../scripts/install-m1b.sh),
  [`scripts/backup-m1b.sh`](../../scripts/backup-m1b.sh),
  [`scripts/status-m1b.sh`](../../scripts/status-m1b.sh),
  [`scripts/rotate-secrets.sh`](../../scripts/rotate-secrets.sh),
  [`scripts/serve-demo.mjs`](../../scripts/serve-demo.mjs)
- Servizi: [`systemd/inventory-backend.service`](../../systemd/inventory-backend.service),
  [`systemd/certbot-renewal-hook.sh`](../../systemd/certbot-renewal-hook.sh),
  [`nginx/inventory.conf`](../../nginx/inventory.conf),
  [`nginx/inventory-limits.conf`](../../nginx/inventory-limits.conf)
- Operatività: [`docs/runbook-m1b.md`](../runbook-m1b.md) (§6 backup, §7 segreti, schema e
  upgrade alla 012, §8 certificati), [`docs/pwa-and-deploy.md`](../pwa-and-deploy.md)
  (`VITE_API_BASE`, service worker)
- Debito e roadmap: [`docs/audit/product-audit.md`](../audit/product-audit.md) (D16-D19,
  D23, D24, D26, D27; PR-10, PR-11, OCR-1)
- CLI backend: [`backend/app/cli.py`](../../backend/app/cli.py) (`create-user`, `check-data`)
