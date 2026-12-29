# Rilascio in LAN con Docker Compose — installazione, esercizio, backup, update (PR-10b-PR-10d)

Guida operativa dell'opzione A approvata in [`lan-release-design.md`](lan-release-design.md).
Copre installazione ed esercizio di base (PR-10b), backup e restore (PR-10c, §8), update,
rollback e stato (PR-10d, §9). Prima di mettere dati reali sul server: timer di backup attivo,
copia fuori sede configurata (§8.3) e una prova di restore riuscita (§8.7).

Niente in questi script dipende da un server, un utente, un NAS o un percorso fisso: tutto
passa da `lan.conf` o dalle opzioni, con i default indicati qui.

## 0. Avvio rapido (`./inventory`)

`./inventory`, nella radice del checkout di esercizio, è il punto d'ingresso unico. Non
duplica la logica: richiama gli script descritti nelle sezioni seguenti.

```bash
./inventory install --server-name <nome o IP>   # prima installazione (§5, lan-install.sh)
./inventory start                               # avvia e aspetta /ready, stampa URL e versione
./inventory status                              # container, salute, versione, URL, ultimo backup, disco
./inventory doctor                              # diagnosi con cosa correggere
./inventory logs backend -n 200                 # log di un servizio (db, migrate, backend, web, ocr); -f per seguirli
./inventory backup                              # backup adesso (§8); --list, --verify
./inventory restore latest --check              # prova di restore (§8.6)
./inventory update v1.2.0                       # update a un tag di rilascio (§9.2)
./inventory users                               # elenco degli utenti; add, password, role, disable, enable (§6)
./inventory stop                                # ferma i container; dati e volumi restano
```

| Comando | Script richiamato | Note |
|---|---|---|
| `start [--timeout S]` | `lan-compose.sh up -d --wait` | Controlla Docker attivo, `lan.conf`, segreti e certificati presenti, porte libere (o già del container `web`), umask e permessi (solo avviso); avvia `db`, `migrate`, `backend`, `web`, poi `ocr`; aspetta `/ready` attraverso nginx (default 180 s). Idempotente: con lo stack già avviato non ricrea nulla. Dopo un restore interrotto a metà si rifiuta di partire (§8.6) |
| `stop` | `lan-compose.sh stop` | I container fermati a mano non ripartono al riavvio del computer finché non si esegue `start` |
| `backup-schedule` | `lan-backup-macos.sh` | Solo macOS: backup pianificato e avviso (§8.4). Senza argomenti mostra il piano |
| `status` | `lan-status.sh` | Esito 1 se c'è un problema (§9.4) |
| `logs [servizio] [-n N] [-f]` | `lan-compose.sh logs` | Default: tutti i servizi, 100 righe |
| `backup`, `restore`, `update <tag>` | `lan-backup.sh`, `lan-restore.sh`, `lan-update.sh` | Stesse opzioni degli script |
| `doctor` | `lan-install.sh --check-permissions` più controlli propri | Vedi sotto. Esito 1 se c'è almeno un PROBLEMA |
| `users [list\|add\|password\|role\|disable\|enable]` | `lan-compose.sh run --rm --no-deps backend python -m app.cli …` | Utenti e accessi (§6, Utenti). Serve il database avviato e, per le password, un terminale |
| `install`, `smoke` | `lan-install.sh`, `lan-smoke.mjs` | `smoke` prende `--base` e `--http-base` da `lan.conf` |

**Cartella di stato**: `--state-dir <cartella>` (prima del comando), altrimenti `LAN_STATE_DIR`,
altrimenti il percorso scritto nel file `.inventory-state` accanto a `./inventory` (una riga,
ignorato da git, non toccato dagli update), altrimenti `deploy/lan/state/`. Esempio per una
cartella di stato fuori dal checkout: `echo /srv/inventory/state > .inventory-state`.

**umask**: ogni comando di `./inventory` gira con `umask 022`, quindi `update` (che fa
`git checkout`) non crea file illeggibili per i container anche da una shell con `umask 077`.
Restano da correggere a mano clone e `git pull` fuori dalla CLI (§2, Permessi).

**`doctor`** controlla, con la correzione indicata accanto a ogni avviso:

| Area | Controllo | Problema (esito 1) / avviso |
|---|---|---|
| Docker | demone, `docker compose` v2, memoria assegnata, avvio automatico (Docker Desktop: "Start Docker Desktop when you sign in"; Linux: `systemctl is-enabled docker`) | memoria sotto `LAN_OCR_MEMORY` + 1 GB / sotto + 2 GB; avvio automatico assente (avviso) |
| Container | restart policy di ogni container del progetto | diversa da `unless-stopped` (`no` per `migrate`) |
| Rete | `LAN_SERVER_NAME`: nome risolto, IP assegnato a questo computer, IP statico o DHCP | IP non di questo computer / IP via DHCP, `localhost` (avvisi) |
| Porte | `LAN_HTTPS_PORT` e `LAN_HTTP_PORT` | occupate da un altro programma |
| Permessi | umask della shell, file del checkout leggibili, cartella di stato 700 | file illeggibili / umask restrittivo (avviso) |
| Disco | spazio libero nel checkout e nella cartella dei backup | sotto 2 GB / sotto 10 GB (avviso) |
| Certificato | scadenza e nome del server nel certificato (SAN) | scaduto o entro 14 giorni, nome non coperto / entro 30 giorni (avviso) |

**Dopo il riavvio del computer**: tutti i servizi tranne `migrate` hanno `restart: unless-stopped`
(test `inventoryCli.test.mjs`, `doctor` lo verifica sui container), quindi ripartono da soli appena
Docker riparte. Su Linux basta il servizio `docker` abilitato al boot. Su macOS con Docker Desktop
servono "Start Docker Desktop when you sign in" e l'accesso dell'utente (anche automatico): senza
accesso Docker Desktop non parte. Verificato sul pilota (2026-12-13): policy corrette su `db`,
`backend`, `web`, `ocr` e Docker Desktop con avvio all'accesso.

## 1. Cosa gira

| Servizio | Immagine | Porte pubblicate | Volumi | Note |
|---|---|---|---|---|
| `web` | `<progetto>-web:<tag>`, build multi-stage da [`deploy/lan/web.Dockerfile`](../../deploy/lan/web.Dockerfile): `npm ci && npm run build` (Node 22), poi `nginx:1.27-alpine` | **443** (HTTPS) e **80** (solo redirect) su `LAN_BIND_ADDRESS` | certificati in sola lettura | Configurazione [`deploy/lan/nginx/`](../../deploy/lan/nginx/): stesse regole di `nginx/inventory.conf` (no-cache su `index.html`/`sw.js`, limiti di richieste (sotto), documenti fino a 50 MB con timeout 120 s, `/health`, `/ready`) |
| `backend` | `<progetto>-backend:<tag>` da [`deploy/lan/backend.Dockerfile`](../../deploy/lan/backend.Dockerfile) (`python:3.12-slim-bookworm` come la CI, dipendenze dal lockfile `backend/requirements.lock`, utente non root, 2 worker uvicorn) | nessuna | `uploads` → `/data/uploads` (`UPLOAD_DIR`) | Healthcheck su `/ready` (503 se il DB non risponde) |
| `migrate` | stessa immagine del backend | nessuna | — | Una tantum prima del backend: `alembic upgrade head`; se fallisce il backend non parte |
| `db` | `postgres:16-alpine` | nessuna | `db-data` | Healthcheck `pg_isready` |
| `ocr` | `LAN_OCR_IMAGE` (default `invapp-ocr-service-ocr-service:latest`, costruita nel repository OCR) | **nessuna** (R10) | `ocr-models` (modelli PaddleOCR) | Il backend lo raggiunge come `http://ocr:8008`; limite di memoria `LAN_OCR_MEMORY` (default 4g) |

Tutti i servizi hanno `restart: unless-stopped` (tranne `migrate`) e log `json-file` ruotati
(10 MB × 5 file per servizio). I volumi hanno il prefisso del progetto Compose
(es. `inventory-lan_db-data`).

**Limiti di richieste (D57)**, in [`inventory-limits.conf`](../../deploy/lan/nginx/inventory-limits.conf)
(stessi valori in `nginx/inventory-limits.conf`, controllati da `scripts/lib/lanNginx.test.mjs`).
Con Docker Desktop nginx vede tutti i dispositivi con lo stesso indirizzo IP: i numeri valgono per
l'intero laboratorio, non per telefono.

| Richieste | Al minuto | Raffica |
|---|---|---|
| Login | 20 | 10 |
| Rinnovo della sessione e uscita | 120 | 40 |
| Resto dell'API | 1200 | 200 |

Oltre il limite nginx risponde 429 e l'app scrive "Troppe richieste in poco tempo: attendi qualche
secondo e riprova."; la sessione resta attiva. Le password sbagliate le conta il backend, a parte
(D28, [`runbook-m1b.md`](../runbook-m1b.md)).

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
- **Barra finale e redirect**: il backend serve gli elenchi senza barra finale (`/api/v1/products`);
  la forma con la barra riceve un solo 307 verso quella senza, sulla stessa origine pubblica
  (nome e porta HTTPS). Il frontend usa sempre la forma senza barra. `lan-smoke.mjs` controlla
  tutti gli elenchi (`documents`, `inventory`, `lots`, `movements`, `preparations`, `products`,
  `recipes`, `suppliers`) nelle due forme. `uvicorn --proxy-headers --forwarded-allow-ips "*"`
  è accettabile perché il backend non pubblica porte: lo raggiunge solo nginx.
- **Permessi**: clonare, aggiornare e installare con `umask 022` (il default di Ubuntu). Con un
  umask che toglie la lettura agli altri utenti (es. `077`) git crea file `600` e cartelle `700`.
  Le immagini rendono comunque leggibili i file copiati dal checkout (`chmod` nei Dockerfile di
  backend e web), ma l'installer lo segnala tra i prerequisiti con il comando per allineare il
  checkout (`chmod -R go+rX <repository>`); `scripts/lan-install.sh --check-permissions` esegue
  solo questo controllo (exit 1 se trova problemi), ripreso da `./inventory doctor` e, come
  avviso, da `./inventory start`; i comandi di `./inventory` girano con `umask 022` (§0). La
  cartella di stato resta privata (`700`).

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
| `scripts/lan-backup.sh`, `scripts/lan-restore.sh` | Backup (DB + upload), verifica, retention, copia fuori sede; restore (§8) |
| `scripts/lib/lan-backup-lib.sh` | Funzioni comuni di backup e restore (retention, lock, checksum, unità systemd) |
| `scripts/lan-backup-drill.sh` | Prova automatica di backup e restore su un progetto usa e getta (§8.8) |
| `scripts/lan-update.sh`, `scripts/lan-rollback.sh`, `scripts/lan-status.sh` | Update a un tag di rilascio, rollback dell'ultimo update, stato in sola lettura (§9) |
| `scripts/lib/lan-release-lib.sh` | Funzioni comuni di update e rollback |
| `scripts/lan-update-drill.sh` | Prova automatica di update e rollback su un repository e un progetto usa e getta (§9.6) |

La **cartella di stato** (default `deploy/lan/state/`, esclusa da git; altrimenti
`--state-dir` o la variabile `LAN_STATE_DIR`) è creata da `lan-install.sh` con permessi 700:

| Percorso | Contenuto | Permessi |
|---|---|---|
| `lan.conf` | Impostazioni senza segreti: `COMPOSE_PROJECT_NAME`, `LAN_STATE_DIR`, `LAN_SERVER_NAME`, `LAN_PUBLIC_ORIGIN`, `LAN_HTTPS_PORT`, `LAN_HTTP_PORT`, `LAN_BIND_ADDRESS`, `LAN_IMAGE_PREFIX`, `LAN_IMAGE_TAG`, `LAN_OCR_IMAGE`, `LAN_OCR_MEMORY`, opzionale `LAN_CERT_DIR`; backup `LAN_BACKUP_*` (§8.2); etichette `LAN_LABEL_PLANT_CODE` (codice stabilimento in etichetta, default vuoto) e `LAN_LOT_CODE_PREFIX` (prefisso dei codici lotto, default `L`), passate al backend come `LABEL_PLANT_CODE` e `LOT_CODE_PREFIX` (dopo una modifica: `scripts/lan-compose.sh up -d backend`) | 644 |
| `secrets/db` | `POSTGRES_USER`, `POSTGRES_DB`, `POSTGRES_PASSWORD` | 600 |
| `secrets/backend` | `DATABASE_URL`, `JWT_SECRET` | 600 |
| `certs/fullchain.pem`, `certs/privkey.pem` | Certificato e chiave per nginx (se `LAN_CERT_DIR` non è impostata) | 644 / 600 |
| `backups/` | Backup locali (default di `LAN_BACKUP_DIR`, §8) | 700, file 600 |
| `logs/` | Log di backend e web delle versioni sostituite da ogni update o tolte dal rollback automatico (§9.2); ultimi 5 file | 700, file 600 |
| `release.current`, `release.previous`, `releases.log` | Versione in esercizio, versione per il rollback, storico di update e rollback (§9); nessun segreto | 644 |

**Fuso orario del laboratorio** (D43): la chiave facoltativa `LAN_LAB_TIMEZONE` di `lan.conf` (default
`Europe/Rome`, passata al backend come `LAB_TIMEZONE`) decide che giorno è "oggi" per la data di
produzione delle etichette, il codice lotto e i lotti scaduti. In Italia non serve aggiungerla. Si usa un
nome come `Europe/Rome`. Dopo una modifica: `scripts/lan-compose.sh up -d backend`. Con un nome sbagliato si
ferma il container `migrate` e il backend non si avvia: l'errore si legge con
`scripts/lan-compose.sh logs migrate`. Nei fusi a ovest di Greenwich un lotto risulta scaduto già nel giorno
della scadenza.

I segreti sono generati con `openssl rand` (password del DB: 48 caratteri esadecimali;
`JWT_SECRET`: 64) e non vengono mai stampati. Sono variabili d'ambiente dei container:
chi può usare Docker sul server può leggerle con `docker inspect` (equivale ad avere i
permessi di root). `lan-backup.sh` **non** salva `secrets/` né i certificati: il restore carica
il dump in un database qualunque, anche di una nuova installazione con segreti nuovi, quindi i
dati non dipendono dai segreti. Per ricostruire il server identico (stesso nome, certificati,
impostazioni) conviene però copiare a parte `lan.conf` e `certs/` (§8.6).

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
   di comando). Se l'utente esiste già lo dice, non cambia nulla e l'installazione prosegue;
10. installa il timer di backup se c'è systemd e la cartella delle unità è scrivibile; altrimenti
   indica il comando con `sudo` (o cron, §8.4).

Se il checkout è esattamente su un tag di rilascio, le immagini prendono quel tag
(`LAN_IMAGE_TAG=v1.0.0`); altrimenti `local`. Le versioni successive si installano con
`scripts/lan-update.sh` (§9), non rilanciando l'installer.

Opzioni: `scripts/lan-install.sh --help` (porte, indirizzo di bind, nome del progetto,
immagine e memoria dell'OCR, cartella dei certificati, backup: `--backup-dir`,
`--backup-copy-dir`, `--backup-schedule`, `--backup-user`, `--no-backup-timer`).

Primo admin in un secondo momento: `./inventory users add` (§6, Utenti).

## 6. Esercizio

```bash
scripts/lan-status.sh                              # riepilogo: versione, servizi, /ready, backup, certificato (§9.4)
scripts/lan-compose.sh ps                          # stato e salute dei servizi
scripts/lan-compose.sh logs --tail 100 backend     # log (anche web, db, ocr, migrate)
scripts/lan-compose.sh restart backend             # riavvio di un servizio
scripts/lan-compose.sh down                        # ferma lo stack; i volumi restano
scripts/lan-compose.sh up -d                       # riavvia lo stack
curl -s https://<nome>/ready                       # {"db": true, "ocr": true}, 503 se il DB è giù
```

`docker compose down -v` (o `docker volume prune`) cancella DB, upload e modelli OCR:
`lan-compose.sh` lo rifiuta; non va eseguito a mano.

**Leggere i log (D26)**. Una riga per richiesta nel backend e una in nginx, con lo stesso
identificativo tra parentesi quadre:

```text
2026-12-27T14:32:05.123+00:00 INFO app.access [4f0c…] GET /api/v1/products 200 12 ms utente=3
2026-12-27T14:32:05+00:00 200 0.014 s backend=0.013 [4f0c…] "GET /api/v1/products HTTP/2.0" 812
```

- L'ora ha il fuso scritto accanto (nei container è UTC: +1 ora in inverno, +2 con l'ora legale).
- Un errore 500 dà al dispositivo l'intestazione `X-Request-ID` e il campo `request_id`: cercando quel
  codice nei log del backend si trova il traceback.
- `app.auth` registra accessi riusciti e rifiutati (con il motivo), uscite e sessioni revocate.
- Nessun dato personale: niente testo cercato, corpo, password, cookie, e-mail o IP; l'utente è solo il
  suo id. Dei messaggi di errore di database e validazione resta il tipo, perché riportano i valori.
- I controlli di salute riusciti (`/health`, `/ready`) non si scrivono, quelli falliti sì. `scaduto` vuol
  dire che chi controllava (Docker aspetta 4 s) ha chiuso prima della risposta: di solito è l'OCR che
  accetta la connessione e non risponde (`./inventory logs ocr`).
- Fanno eccezione le poche righe di avvio del processo principale di uvicorn, senza data
  (`./inventory logs` le mostra comunque; `scripts/lan-compose.sh logs -t` aggiunge l'ora di Docker), e i
  messaggi di errore propri di nginx, che riportano la richiesta intera e l'IP.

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

### Utenti

Non c'è una pagina dell'app per gli utenti: si gestiscono dal server (D54). Se il nome manca viene
chiesto; la password si digita due volte, almeno 8 caratteri, e non compare a video né nella riga
di comando. Per `add` e `password` serve un terminale (da un altro computer `ssh -t`, non `ssh`), senza
`|` o `>`: altrimenti il comando si rifiuta, perché la password si vedrebbe mentre la si digita.

```bash
./inventory users                                   # elenco: utente, ruolo, attivo o disattivato, data di creazione
./inventory users add                               # nuovo utente: email, ruolo, password
./inventory users password mario@azienda.it         # password nuova
./inventory users role mario@azienda.it operatore   # ruolo: admin, operatore, lettura
./inventory users disable mario@azienda.it          # chi lascia il laboratorio
./inventory users enable mario@azienda.it           # riattiva, con la password che aveva
```

- **disable**: l'utente non entra più e i dispositivi già collegati sono esclusi alla prima
  richiesta. I dati che ha registrato restano: gli utenti non si cancellano.
- **password**: tutte le sessioni dell'utente si chiudono. Un dispositivo già collegato può
  lavorare ancora per i minuti che restano al suo accesso (al massimo 15), poi deve rientrare con
  la password nuova. Per escludere subito qualcuno: `disable`.
- **role**: vale dalla richiesta successiva; i pulsanti si aggiornano ricaricando l'app.
- **add** su un utente che esiste già: esito 1, password e ruolo restano quelli di prima.
- L'unico amministratore attivo non si può disattivare né declassare.
- Dopo un restore sui dati in uso gli utenti tornano quelli del backup: ricontrollarli (§8.6).

Esiti: 0 fatto, 1 rifiutato o annullato, 2 database non raggiungibile.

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
| `migrate` esce con 255: `No config file 'alembic.ini' found` | Immagine costruita, prima della correzione dei Dockerfile, da un checkout fatto con umask `077` (file `600` illeggibili per l'utente `app`) | `scripts/lan-install.sh --check-permissions`; `chmod -R go+rX <repository>` e rilanciare l'installer (idempotente), che ricostruisce le immagini |
| `/ready` 200 con `"ocr": false` | OCR in avvio o fermo | `scripts/lan-compose.sh ps ocr`; l'estrazione risponde 502 finché l'OCR non è pronto |
| Pagina Documenti: la cronologia non si carica; `GET /api/v1/documents` risponde 301 verso `/documents/` (ciclo con il 307 del backend) | Installazioni precedenti alla correzione: la location dei documenti finiva con `/` e nginx, con `proxy_pass`, risponde da sé 301 alla forma senza barra; il backend serve gli elenchi senza barra e rimanda la forma con la barra | Aggiornare il rilascio (§9). Regola della configurazione: nessuna location verso il backend con `/` finale nel prefisso (test `scripts/lib/lanNginx.test.mjs`) |
| Con `--https-port` diversa da 443, un elenco chiesto con la barra finale (`/api/v1/products/`) porta a `https://<nome>/…` sulla 443 | Installazioni precedenti alla correzione: nginx inoltrava `Host $host`, senza porta, e il backend costruisce da lì l'URL assoluto del suo 307 | Aggiornare il rilascio (§9): nginx inoltra `Host` e `X-Forwarded-Host` come `<nome>:<porta pubblicata>` (porta da `LAN_HTTPS_PORT`, non dal client) e `X-Forwarded-Port` |
| Righe di una fattura lunga senza prodotto abbinato, ricerche che falliscono, telefoni che al mattino sembrano scollegati | Installazioni precedenti a D57: 100 richieste al minuto per l'API e 10 per login, rinnovo e uscita, contate per tutto il laboratorio, con risposta 503 | Aggiornare il rilascio (§9); limiti nuovi in §1 |
| 400 "Invalid host header" | Il nome usato dal browser non è `LAN_SERVER_NAME` | Usare il nome configurato (o aggiornare `lan.conf` e `up -d`) |

## 8. Backup e restore (PR-10c)

### 8.1 Cosa contiene un backup

Un backup è una cartella `backup-AAAAMMGGTHHMMSSZ` (data e ora UTC) nella cartella dei backup:

| File | Contenuto |
|---|---|
| `db.dump` | `pg_dump -Fc` del database (formato custom, compresso) |
| `uploads.tar.gz` | Tutti i file del volume `uploads` (documenti caricati) |
| `MANIFEST` | Progetto, database, revisione Alembic, dimensioni, sha256 e numero di file degli upload |
| `SHA256SUMS` | Checksum di `db.dump`, `uploads.tar.gz` e `MANIFEST` |

- **Stesso istante logico**: prima il dump (una transazione con snapshot coerente), poi
  l'archivio degli upload. Ogni documento presente nel DB ha quindi il suo file nell'archivio;
  un file caricato tra i due passi resta solo come file in più, senza riga nel DB.
- **Scrittura atomica**: tutto si scrive in `.tmp-backup-...` e diventa `backup-...` con un
  rename solo dopo la verifica. Un backup interrotto non lascia mai una cartella `backup-...`
  incompleta; le `.tmp-` rimaste vengono rimosse al backup successivo.
- **Verifica a ogni backup**: file non vuoti, checksum, `MANIFEST` coerente, archivio leggibile,
  `pg_restore --list` sul dump (nel container `db`). Se qualcosa fallisce l'esito è non zero.
- **Lock**: due backup (o un backup e un restore) non girano insieme (`.lock` con il PID).
- **Nessun segreto**: il dump si fa sul socket interno del container `db`, senza password;
  i log riportano solo nomi, dimensioni e tempi.
- **Dati personali, non cifrati**: i backup contengono anagrafiche, documenti caricati e gli
  **hash delle password** degli utenti (bcrypt). Non c'è cifratura: la cartella è 700, i file
  600, e la copia fuori sede va protetta allo stesso modo (accesso limitato all'amministratore,
  disco o condivisione non accessibile agli utenti). Chi ha un backup può leggere tutti i dati.
- Non contiene `secrets/`, certificati e `lan.conf` (§3, §8.6) né i modelli OCR (si riscaricano).

### 8.2 Impostazioni (`lan.conf`)

`lan-install.sh` le scrive alla prima installazione; in un `lan.conf` più vecchio mancano e
valgono i default. Si cambiano modificando `lan.conf` (o, per una singola esecuzione, con le
opzioni di `lan-backup.sh --help`).

| Chiave | Default | Significato |
|---|---|---|
| `LAN_BACKUP_DIR` | `<stato>/backups` | Cartella dei backup locali (percorso assoluto). Se esiste già deve essere vuota o contenere il marcatore `.lan-backups` |
| `LAN_BACKUP_COPY_DIR` | vuota (nessuna copia) | Copia fuori sede: cartella **già montata** con il marcatore `.lan-backups` (§8.3) |
| `LAN_BACKUP_KEEP_DAILY` | `14` | Backup giornalieri conservati (minimo 1) |
| `LAN_BACKUP_KEEP_WEEKLY` | `8` | Backup settimanali conservati |
| `LAN_BACKUP_SCHEDULE` | `02:00` | Orario del timer, formato `OnCalendar` di systemd (es. `02:00`, `Mon..Sat 23:30`). Su macOS solo `HH:MM`, un backup al giorno |
| `LAN_BACKUP_ALERT_HOURS` | `36` | Ore senza un backup riuscito dopo le quali `status`, `doctor` e l'agente macOS avvisano |

**Retention** (dopo ogni backup, nella cartella locale e nella copia): si tiene il backup più
recente in assoluto, il più recente di ciascuno degli ultimi 14 giorni che hanno un backup e il
più recente di ciascuna delle ultime 8 settimane (lunedì-domenica, UTC; le settimane coperte dai
giornalieri contano tra le 8). Con un backup al giorno restano circa 19-20 backup, il più vecchio
di circa 8 settimane. La pulizia cancella **solo** sottocartelle complete con nome
`backup-AAAAMMGGTHHMMSSZ`, figlie dirette di una cartella con il marcatore, mai collegamenti
simbolici, mai altri file; l'ultimo backup valido non viene mai cancellato, e un backup fallito
non avvia la pulizia.

Per ogni giorno (UTC) resta quindi **solo il backup più recente**, anche tra quelli fatti a mano:

- il **backup dell'ultimo update** (quello indicato in `release.previous`, §9.3) non viene mai
  cancellato, né in locale né nella copia, qualunque cosa succeda nello stesso giorno. Torna a
  seguire le regole normali quando un nuovo update ne registra un altro o dopo un rollback riuscito;
- un backup fatto a mano poco prima di un update viene sostituito da quello che l'update fa da sé
  (stessi dati, più recente): non serve farlo;
- anche il backup di sicurezza di un restore o di un rollback segue le regole normali: un altro
  backup nello stesso giorno lo cancella. Se serve ancora, va copiato altrove prima.

### 8.3 Copia fuori sede (da collegare)

La destinazione non è decisa: dipende dall'infrastruttura di ogni azienda (NAS, disco USB,
condivisione di rete, altro server). Lo script copia in una **cartella locale o montata** e non
monta nulla da solo. Per collegarla:

1. Montare la destinazione sul server in modo permanente (voce in `/etc/fstab` o unità
   `.mount`/`.automount` di systemd), per esempio in `/mnt/<nome-scelto>`: condivisione SMB/CIFS
   o NFS del NAS, oppure un disco USB. Le credenziali di una condivisione SMB vanno in un file
   `credentials=` con permessi 600, non nella riga di `fstab`.
2. Creare la cartella dei backup sulla destinazione e il marcatore, **con la destinazione montata**:
   `mkdir -p /mnt/<nome-scelto>/<cartella> && touch /mnt/<nome-scelto>/<cartella>/.lan-backups`.
   L'utente del backup (`--backup-user`) deve poterci scrivere.
3. Impostare `LAN_BACKUP_COPY_DIR=/mnt/<nome-scelto>/<cartella>` in `lan.conf`.
4. Provare: `scripts/lan-backup.sh` e poi `scripts/lan-backup.sh --list` (mostra entrambe le cartelle).

**Su macOS** un disco USB si monta da solo in `/Volumes/<nome-disco>`: si parte dal passo 2, con
`/Volumes/<nome-disco>/<cartella>` al posto di `/mnt/...`. macOS protegge i dischi esterni: al primo
backup può chiedere il permesso di accesso (§8.4). Se il disco è scollegato la copia fallisce, il
backup locale resta valido e l'agente continua ad avvisare.

Il marcatore serve a riconoscere una destinazione non montata: in quel caso la cartella sotto il
punto di montaggio è vuota, il marcatore manca e la copia **fallisce** (esito non zero e avviso)
invece di riempire il disco del server. Il backup locale resta valido. Ogni copia è verificata
con i checksum sulla destinazione e scritta con lo stesso schema `.tmp-` + rename.

### 8.4 Pianificazione e avvisi

Con systemd `lan-install.sh` installa tre unità con il nome del progetto (default `inventory-lan`):

| Unità | Ruolo |
|---|---|
| `<progetto>-backup.timer` | Ogni giorno a `LAN_BACKUP_SCHEDULE` (con un ritardo casuale fino a 5 minuti), `Persistent=true`: un backup saltato a server spento parte all'avvio successivo |
| `<progetto>-backup.service` | Esegue `scripts/lan-backup.sh --state-dir <stato>` come `--backup-user` (default: chi lancia l'installer, anche via `sudo`; deve poter usare Docker) |
| `<progetto>-backup-failure.service` | `OnFailure`: scrive nel journal/syslog con priorità `err` "BACKUP FALLITO per <progetto>…" |

Il timer richiede root: se l'installer gira senza, indica il comando
`sudo scripts/lan-install.sh --state-dir <stato> --install-backup-timer` (idempotente: riscrive
le unità solo se cambiano). Rimozione: `sudo scripts/lan-install.sh --state-dir <stato> --remove-backup-timer`
(i backup restano). Senza il timer: `--no-backup-timer`.

```bash
systemctl list-timers inventory-lan-backup.timer          # prossima esecuzione
journalctl -u inventory-lan-backup.service -n 50          # log dell'ultimo backup
journalctl -p err -t inventory-lan-backup                 # avvisi di fallimento
cat <cartella dei backup>/BACKUP_FAILED                   # presente solo se l'ultimo backup è fallito
cat <cartella dei backup>/LAST_SUCCESS                    # nome dell'ultimo backup riuscito
```

Per ricevere l'avviso per email o su un sistema di monitoraggio si collega quel canale al
journal (es. inoltro syslog) oppure si sostituisce `ExecStart` di
`<progetto>-backup-failure.service` con il proprio comando, senza toccare gli script.
#### macOS (launchd)

Su macOS non c'è systemd e l'installer **non** pianifica nulla da solo: l'agente si attiva a parte.

| Comando | Effetto |
|---|---|
| `./inventory backup-schedule` | Solo il **piano**: controlli, percorsi e contenuto del file. Non scrive nulla |
| `./inventory backup-schedule install` | Scrive `~/Library/LaunchAgents/lab-inventory.<progetto>.backup.plist` e lo attiva. Senza `sudo` |
| `./inventory backup-schedule status` | Stato dell'agente, ultimo backup, ultime righe del log |
| `./inventory backup-schedule remove` | Disattiva e cancella l'agente. I backup restano |

L'agente esegue `scripts/lan-backup-watch.sh` ogni ora e all'accesso dell'utente:

1. se manca il backup previsto dalle `LAN_BACKUP_SCHEDULE`, lo fa. Se a quell'ora il Mac era in stop
   o spento, il backup parte alla prima occasione. Aspetta Docker fino a 5 minuti;
2. se il backup fallisce mostra una **notifica** e riprova dopo un'ora;
3. se da più di `LAN_BACKUP_ALERT_HOURS` ore non c'è un backup riuscito mostra una **finestra** con il
   motivo, che resta fino a "Ho capito" o per un'ora. Al massimo un avviso ogni 12 ore;
4. se fallisce solo la copia esterna, il backup locale vale e l'avviso si ripete ogni 12 ore.

Lo stesso controllo è in `./inventory status` e `./inventory doctor`: backup troppo vecchio o non
pianificato = problema, esito 1. Il log è `<stato>/backup-macos.txt` (al massimo 256 KB circa).

**Piano di installazione su un Mac**

1. `./inventory backup` e `./inventory restore latest --check`: un backup buono prima di cambiare qualcosa.
2. `./inventory backup-schedule`: leggere il piano, in particolare "Controlli".
3. `./inventory backup-schedule install`. Se il backup del giorno manca parte subito. macOS può
   mostrare "Elementi in background aggiunti": è l'agente.
4. Dopo qualche minuto `./inventory backup-schedule status`: agente attivo, ultimo esito 0, backup recente.
5. Il giorno dopo `./inventory status`: nessun problema nella sezione Backup.
6. Prova dell'avviso, facoltativa: con Docker Desktop chiuso e l'ultimo backup vecchio di oltre un
   giorno deve comparire la notifica entro un'ora.

**Impostazioni del Mac da controllare a mano** (gli script non le toccano)

- Docker Desktop avviato all'accesso (Settings > General): `./inventory doctor` lo controlla.
- L'utente deve essere collegato: l'agente e Docker Desktop funzionano solo nella sua sessione. Dopo un
  riavvio con FileVault attivo serve la password, e fino ad allora non parte nulla.
- In stop non gira nulla: il backup si recupera al risveglio. Per un server è meglio evitare lo stop.
- Se backup o stato stanno in Scrivania, Documenti, Download o su un disco esterno, macOS chiede un
  permesso. Se è stato negato: Impostazioni di Sistema > Privacy e sicurezza > File e cartelle.

**Limiti**: gli avvisi si vedono solo sullo schermo di quel Mac. Se l'agente viene tolto, o si torna a una
versione senza `scripts/lan-backup-watch.sh`, nessuno avvisa: restano `./inventory status` e `doctor`.

Senza systemd né launchd (es. un NAS con Docker) si pianifica con cron, con la stessa frequenza:
`0 2 * * * /percorso/repo/scripts/lan-backup.sh --state-dir /percorso/stato >> /percorso/backup.txt 2>&1`
(qui l'avviso è solo `BACKUP_FAILED` e l'esito di cron).

### 8.5 Comandi

```bash
scripts/lan-backup.sh                      # backup adesso (stessa procedura del timer)
scripts/lan-backup.sh --list               # backup locali e fuori sede, con revisione e dimensioni
scripts/lan-backup.sh --verify             # riverifica l'ultimo (o --verify <nome>)
```

### 8.6 Restore

`scripts/lan-restore.sh <backup|latest> <modalità>`: il backup si indica per nome o percorso e
deve stare nella cartella dei backup, nella copia fuori sede o in una cartella `--from` (con il
marcatore); altri percorsi sono rifiutati. Prima di tutto il backup viene verificato. Per default
il DB in uso non viene mai sovrascritto: la modalità è obbligatoria.

| Modalità | Effetto |
|---|---|
| `--check` | Prova non distruttiva: ripristina in `restore_check_<data>` sullo stesso PostgreSQL, confronta revisione Alembic e numero di upload con il `MANIFEST`, stampa righe per tabella, poi cancella il database temporaneo |
| `--target-db <nome> [--uploads-dir <cartella>]` | Ripristina in un **nuovo** database (non deve esistere, non può essere quello in uso) e lo lascia lì, per esempio per recuperare un dato cancellato; con `--uploads-dir` estrae anche gli upload sull'host |
| `--replace-live` | Sostituisce DB e upload in uso. Prima esegue **sempre** un backup di sicurezza dello stato attuale (se il DB in uso non esiste più salva almeno gli upload in `safety-uploads-<data>.tar.gz`); se il backup di sicurezza fallisce non tocca nulla. Ferma `backend` e `web`, ricrea il DB, ripristina dump e upload, controlla revisione e numero di file, riavvia i servizi che erano attivi (`migrate` porta lo schema a head). La numerazione dei codici lotto non torna indietro (qui sotto) |

**Codici lotto dopo `--replace-live`** (D61). I codici delle preparazioni (`L20261227-03`) vengono
da un contatore giornaliero salvato nel database. Tornando a un backup più vecchio il contatore
tornerebbe indietro, e un'etichetta nuova avrebbe lo stesso codice di una stampata dopo il backup.
Lo script lo evita, e dice nell'output quale dei due casi vale:

- **il database in uso c'è ed è il seguito del backup**: i contatori si leggono prima di cancellarlo
  e dopo il restore si riportano almeno a quei valori. La numerazione prosegue da dove era arrivata;
- **il database in uso è perso** (o è quello vuoto di un server appena reinstallato, o è rimasto a
  metà per un restore interrotto, o è più vecchio del backup, come su un server di riserva
  ripristinato tempo fa): gli ultimi numeri non si possono sapere, quindi la numerazione
  **salta avanti di 50** per i giorni fino a domani, compreso l'anno prima del backup (preparazioni
  registrate in ritardo). Un codice come `L20261227-54` è normale, e oltre 99 le cifre diventano tre.
  Il margine non basta solo se dopo il backup sono state fatte più di 50 preparazioni con la stessa
  data, o se si perde di nuovo il database e si riusa lo stesso backup: per questo, finito il
  restore, conviene fare subito un backup nuovo.

Un caso lo script non lo riconosce: un server di riserva che ha già una copia di uno o due giorni prima.
Lì i contatori possono sembrare aggiornati anche se il server perso ha stampato altre etichette dopo il
backup: prima di creare preparazioni va controllato l'ultimo codice stampato.

Se alla fine compare `ERRORE: la numerazione dei codici lotto NON è stata riportata avanti`, dati e
upload sono a posto e i servizi partono (esito 0), ma prima di creare preparazioni va ripetuto lo
stesso restore con il comando indicato. Con un backup di una versione senza codici lotto automatici
non c'è un contatore da correggere: la numerazione riparte da 01 e lo script avvisa.

**Ripristino su un server nuovo** (server perso o disco guasto):

1. Installare il server come in §5, con lo stesso `--server-name` (e i certificati); i segreti nuovi vanno bene.
2. Rendere disponibile il backup: copiarlo nella cartella dei backup locale, oppure montare la
   copia fuori sede e passarla con `--from <cartella>`.
3. `scripts/lan-restore.sh <backup> --replace-live` (con `--from <cartella>` se serve).
4. Controllare login, inventario e un documento dall'interfaccia; poi riattivare il timer se
   non c'è (`--install-backup-timer`).

**Restore interrotto a metà** (disco pieno, errore, Terminale chiuso, corrente mancata). Il database può
sembrare a posto ma avere righe o documenti in meno. `--replace-live` lo segna nel file
`.restore-incomplete` della cartella di stato, che contiene il nome del backup con i dati di prima e
sparisce da solo quando un restore arriva in fondo. Finché c'è, `./inventory start`, backup, update e
rollback si rifiutano di lavorare sui dati incompleti, e `./inventory status` lo segnala. Un backup in
quel momento sarebbe parziale e potrebbe cancellare quello buono. Per uscirne: `./inventory backup`
non salva nulla ma stampa i due comandi da copiare, che cancellano il database incompleto e
ripristinano i dati di prima. Se risponde che il container `db` non è in esecuzione, prima
`scripts/lan-compose.sh up -d --wait db`. Se si era interrotto un rollback vedi §9.5.

Il backup e il codice devono essere compatibili: un backup con una revisione Alembic **più
vecchia** del codice viene portato a head da `migrate` al riavvio; un backup **più recente** del
codice va ripristinato dopo aver installato il tag di rilascio corrispondente (PR-10d).

**Utenti dopo un restore.** `--replace-live` e il rollback con `--restore-backup` (§9.3) riportano anche
gli utenti allo stato del backup: chi è stato disattivato dopo il backup torna attivo e valgono di nuovo
le password e i ruoli di allora. Tornano anche le sessioni: un dispositivo già collegato al momento del
backup, e non più usato da allora, può rientrare senza password finché la sessione non scade (7 giorni);
gli altri devono fare di nuovo l'accesso. Appena finito il restore:

1. `./inventory users`: confrontare l'elenco con le persone che lavorano davvero in laboratorio;
2. ripetere `users disable` per chi se n'è andato;
3. ripetere `users password` e `users role` per i cambi fatti dopo il backup, e `users add` per gli
   utenti creati dopo. `users password` chiude anche le sessioni tornate valide.

### 8.7 Prova di restore mensile, RPO e RTO

Una volta al mese (e dopo ogni cambio di destinazione o di server):

```bash
scripts/lan-restore.sh latest --check                       # ultimo backup locale
scripts/lan-restore.sh latest --from <copia fuori sede> --check   # ultima copia fuori sede
cat <cartella dei backup>/LAST_RESTORE_CHECK                # data ed esito dell'ultima prova
```

Esito atteso: `PROVA DI RESTORE OK`. Non ferma il servizio e non tocca il DB in uso.

| Obiettivo | Valore atteso | Da cosa dipende |
|---|---|---|
| **RPO** (dati persi al massimo) | **24 ore** | Un backup per notte. Se si perde anche il server, conta l'ultima copia fuori sede riuscita: senza `LAN_BACKUP_COPY_DIR` il RPO verso un guasto del disco non è garantito |
| **RTO** (tempo per tornare operativi) | **1 ora** | Restore vero e proprio: secondi (misure qui sotto). Il tempo è dominato dalla preparazione di un server nuovo (Docker, clone, build delle immagini: 10-20 minuti) e dalla copia del backup dalla destinazione fuori sede |

Misure della prova su questa macchina (2026-12-08, `scripts/lan-backup-drill.sh --scale 2000`:
6049 righe, 42 documenti, circa 40 MB di upload non comprimibili): backup 5 s (dump 135 KB,
upload 40 MB), prova `--check` 3 s, `--replace-live` con backup di sicurezza 17 s, restore dopo
la distruzione del DB 5 s. Su un'installazione reale i tempi crescono soprattutto con il volume
degli upload.

### 8.8 Prova automatica (drill)

```bash
npm run lan:backup-drill          # oppure scripts/lan-backup-drill.sh [--scale N] [--keep]
```

Crea un progetto Compose usa e getta (`inventory-lan-drill`, cartella di stato temporanea,
segreti casuali), avvia solo `db`, `migrate` e `backend` **senza porte pubblicate**, carica dati
di esempio via API (utente, fornitore, prodotto, lotto, movimento, 2 documenti), fa backup,
verifica, `--check`, controlla i rifiuti (DB in uso, nessuna modalità, percorso esterno),
`--replace-live` con il DB presente, poi **cancella DB e upload** e fa `--replace-live`.
Alla fine confronta righe per tabella, revisione Alembic e sha256 di ogni upload con quelli di
partenza, fa login e legge lotto e documenti via API. Prima del backup, dopo il backup e dopo i due
restore crea una preparazione: nessun codice lotto si deve ripetere (§8.6).
Rimuove container e volumi del solo progetto di prova e rifiuta di partire se esistono già. Gira
anche nel job CI `lan-packaging`.
I test degli script (retention, lock, manifest, rifiuti, timer) sono in
`scripts/lib/lanBackup.test.mjs` (`npm run test:scripts`).

## 9. Update, rollback e stato (PR-10d)

### 9.1 Tag di rilascio

Una versione installabile è un **tag git annotato** sul ramo `main`, nella forma
`vMAJOR.MINOR.PATCH` (es. `v1.0.0`; `-rc.N` per le prove). Il tag è anche il tag delle immagini
Docker (`<prefisso>-backend:v1.0.0`), quindi può contenere solo lettere, cifre, `.`, `_` e `-`.
Lo crea chi gestisce i rilasci, dopo il merge su `main` e la CI verde:

```bash
git checkout main && git pull
git tag -a v1.0.0 -m "Rilascio v1.0.0: <sintesi>"
git push origin v1.0.0
```

**Durante il pilota** i tag si creano su `dev` e hanno la forma `v0.1.0-pilot.N`, dopo la CI verde e
`npm run e2e:verify` sul commit da rilasciare: `main` è fermo a prima del backend e si riallinea con la
prima versione stabile. Il comando è lo stesso, con il commit di `dev`:
`git tag -a v0.1.0-pilot.N <commit> -m "…"`.

Nelle note del rilascio (descrizione del tag o della release su GitHub) vanno indicate le
migrazioni Alembic incluse, le nuove chiavi di `lan.conf` (l'update non le aggiunge da solo) e
un eventuale cambio dell'immagine OCR (`LAN_OCR_IMAGE`, aggiornata a mano con `up -d ocr`).

### 9.2 Update

```bash
cd /opt/inventory-app                      # il checkout di esercizio
scripts/lan-update.sh v1.1.0
```

Il checkout non deve avere modifiche ai file tracciati (la cartella di stato è ignorata da git).
Lo script si riesegue da una copia temporanea perché cambia il checkout in cui si trova, e in
ordine:

1. `git fetch --tags` (se c'è il remote `origin`; `--skip-fetch` per un server isolato, dopo aver
   portato il tag in altro modo) e controllo che il tag esista (`--allow-ref` accetta un commit,
   solo per prove o emergenze);
2. **build** delle immagini del tag (backend e, se lo stack ha `web`, web) da un'esportazione del
   tag: la versione in uso **continua a servire**;
3. **backup** completo (§8): se fallisce, l'update non parte;
4. **`check-data`** con la nuova immagine sul DB in uso: con violazioni l'update non parte
   (runbook-m1b §7);
5. copia dei **log** di backend e web in `<stato>/logs/<versione>-<data UTC>.txt` (i container nuovi
   partono con i log vuoti): ultime 100.000 righe e al massimo 10 MB per servizio, ultimi 5 file; se
   non riesce, un avviso e l'update prosegue. Poi **fermo** di backend e web e **migrazione** (`alembic upgrade head`) in un container una
   tantum con la nuova immagine. Le migrazioni girano in un'unica transazione: se una fallisce lo
   schema resta com'era e **riparte la versione precedente**;
6. **switch**: `LAN_IMAGE_TAG` in `lan.conf`, `git checkout --detach <tag>`, avvio con attesa dei
   controlli di salute, verifica dell'immagine del backend, di `/ready` dal backend e attraverso
   nginx;
7. se la nuova versione non diventa sana: copia dei suoi log in `<stato>/logs/`, come al passo 5, e
   **rollback automatico** (§9.3), salvo `--no-auto-rollback`.

Il servizio resta fermo solo tra il passo 5 e la fine del 6 (nelle prove: 12-18 s). Il servizio
OCR e il database (immagine `postgres`) non vengono toccati. Le immagini delle versioni precedenti
restano sul server per il rollback; per liberare spazio si rimuovono a mano le più vecchie
(`docker image ls '<prefisso>-*'`, `docker image rm <prefisso>-backend:<tag vecchio>`).

Dopo un update che cambia il frontend, i dispositivi con l'app già aperta o installata (service
worker attivo) mostrano il banner "Nuova versione disponibile": "Aggiorna ora" ricarica la versione
nuova. Procedura per i telefoni e come sbloccarne uno rimasto sulla versione vecchia:
`docs/pwa-and-deploy.md`, "Aggiornare il service worker sui telefoni".

**Update alla migrazione 014 (allergeni da verificare)**: dopo l'update tutti i prodotti sono "da
verificare" e le nuove preparazioni restano bloccate finché un operatore o un admin non conferma gli
allergeni degli ingredienti (da Catalogo, che con il filtro "Allergeni da verificare" li elenca tutti, oppure
dalla ricetta, "Verifica <prodotto>"). Conviene farlo prima dell'inizio del
lavoro. Le etichette già create si ristampano, con un avviso. Il rollback toglie solo le conferme:
allergeni e tracce restano, e un nuovo update riparte con tutto da verificare.

**Update alla migrazione 015 (scadenza dei lotti)**: i carichi da documento chiedono per ogni riga la scadenza
oppure "Senza scadenza". Un telefono con l'app non aggiornata riceve un rifiuto con un messaggio: va toccato
"Aggiorna ora". I lotti già caricati senza data risultano "Non indicata" in Inventario e si
correggono da Catalogo, aprendo il prodotto. Il rollback toglie
solo la scelta "Senza scadenza"; date, fornitori e giacenze restano.

**Update alla migrazione 016 (movimenti annullati)**: i movimenti non si eliminano più, un amministratore li
annulla con un motivo. Su un telefono con l'app non aggiornata "Elimina" viene rifiutato con un messaggio: va
toccato "Aggiorna ora". I movimenti già registrati non dicono chi li ha fatti; quelli eliminati prima
dell'update non tornano. Il rollback non cambia le giacenze: per ogni movimento annullato aggiunge quello
opposto, con una nota che dice chi, quando e perché; si perde solo chi ha registrato i movimenti.

**Update alla migrazione 017 (lotti nelle preparazioni)**: preparando un'etichetta l'app chiede quali lotti si
stanno usando. Nessuno è già scelto e non è obbligatorio: se manca un lotto, o è scaduto, l'app lo elenca e si
può preparare lo stesso. Le giacenze non cambiano e l'etichetta stampata è quella di prima. La pagina nuova
"Tracciabilità" trova le etichette partendo dal lotto del fornitore; i lotti dimenticati si aggiungono da lì. Le
preparazioni fatte prima dell'update non hanno lotti: si possono indicare a mano, tranne quelle importate dal
vecchio archivio. Un telefono con l'app non aggiornata prepara senza indicare lotti: va toccato "Aggiorna ora".
Il rollback conserva i lotti indicati, che tornano visibili al prossimo update; intanto la versione precedente
non li mostra e lascia eliminare un lotto senza movimenti anche se era indicato: in quel caso la sua riga si perde.
Dopo un rollback i telefoni che hanno ancora l'app nuova possono scegliere dei lotti che il server non registra:
l'app lo dice dopo aver creato l'etichetta, e quei lotti vanno segnati a parte.

### 9.3 Rollback

```bash
scripts/lan-rollback.sh                    # torna alla versione dell'ultimo update
scripts/lan-rollback.sh --restore-backup   # ...ripristinando il backup preso dall'update
```

Torna alla versione registrata in `release.previous` (un passo solo: dopo un rollback riuscito un
secondo viene rifiutato finché non c'è un nuovo update). Le immagini della versione precedente, se
mancano, vengono ricostruite dal commit registrato.

| Caso | Cosa fa | Dati scritti dopo l'update |
|---|---|---|
| Lo schema non è cambiato | Solo switch di codice e immagini | Conservati |
| Lo schema è cambiato (default) | Backup di sicurezza, fermo, `alembic downgrade` alla revisione precedente **con l'immagine attuale** (che contiene le migrazioni da annullare), switch | Conservati, tranne quelli nelle colonne o tabelle che il downgrade elimina |
| `--restore-backup` | Verifica del backup dell'update, fermo di `backend` e `web` (anche se non risultano attivi), `lan-restore.sh <backup dell'update> --replace-live` (che fa a sua volta un backup di sicurezza), switch | **Persi**: si torna allo stato del backup |

Se il downgrade fallisce, lo schema resta com'era e riparte la versione attuale; in quel caso si
usa `--restore-backup`. Alla fine il rollback verifica immagine, revisione Alembic e `/ready`, e solo
allora rimuove `release.previous`: un rollback interrotto si può rilanciare. Due eccezioni, spiegate dai
messaggi e in §9.5: se il restore si è rotto a metà va prima cancellato il database incompleto; se la
versione precedente ha ancora gli script vecchi, il comando può rispondere "nessun update da annullare".

Con `--restore-backup` il backup dell'update viene controllato **prima di fermare qualcosa**: deve
esserci (nella cartella dei backup o nella copia fuori sede), superare i checksum e avere la revisione
Alembic della versione precedente. Altrimenti il comando si ferma, il servizio continua e viene
suggerito il rollback senza backup (`alembic downgrade`). Versione, checkout e `release.previous`
cambiano solo a restore riuscito.

### 9.4 Stato

`scripts/lan-status.sh` (o `./inventory status`) mostra, in sola lettura: versione in esercizio,
URL pubblico e versione per il rollback, ultimo evento di `releases.log`, stato e immagine di ogni
servizio, `/ready` dal backend e attraverso nginx, revisione Alembic, ultimo backup (data UTC, età
ed esito), avviso `BACKUP_FAILED`, ultima prova
di restore, copia fuori sede montata, spazio libero, timer di backup e scadenza del certificato.
Esce con 1 se c'è un problema (servizio non sano, `/ready` diverso da 200, ultimo backup fallito
o più vecchio di 36 ore, certificato in scadenza entro 14 giorni; soglie in
`LAN_STATUS_BACKUP_MAX_AGE_H`, che prevale su `LAN_BACKUP_ALERT_HOURS`, e `LAN_STATUS_CERT_MIN_DAYS`), quindi si può usare anche in un
controllo periodico (cron o monitoraggio).

### 9.5 Se qualcosa va storto

Dopo un rollback automatico la causa si cerca nei log salvati della versione tolta,
`<stato>/logs/<tag nuovo>-<data UTC>.txt`: `lan-compose.sh logs` mostra ormai solo quella tornata in
esercizio.

| Situazione | Stato dopo lo script | Cosa fare |
|---|---|---|
| Update rifiutato prima del fermo (tag assente, checkout modificato, backup o `check-data` falliti) | Nulla è cambiato | Correggere la causa indicata e rilanciare |
| Migrazione fallita | Versione precedente di nuovo in esercizio, schema invariato | Segnalare il difetto della release; non serve rollback |
| Nuova versione non sana, rollback automatico riuscito | Versione precedente in esercizio | `scripts/lan-compose.sh logs --tail 200 backend` per la causa |
| `--restore-backup` rifiutato: backup dell'update assente, rovinato o di un'altra revisione | Nulla è cambiato, servizio in esercizio | `scripts/lan-rollback.sh` senza `--restore-backup` |
| `--restore-backup` fallito prima di toccare il database (backup di sicurezza non riuscito, spazio, lock) | Versione attuale di nuovo in esercizio, dati invariati | Correggere la causa e rilanciare lo stesso comando |
| `--restore-backup` fallito a database già sostituito | Servizi **fermi**, versione e `release.previous` invariati; database incompleto e segnato come tale (§8.6): start, backup, update e rollback senza opzioni si rifiutano. I dati di prima sono nel backup di sicurezza indicato dal messaggio e in `releases.log` | Copiare i comandi stampati: cancellare il database incompleto, poi riprovare il rollback oppure restare alla versione attuale ripristinando il backup di sicurezza. Se anche il secondo tentativo si rompe, il messaggio indica ancora il primo backup di sicurezza, quello giusto |
| Terminale chiuso o corrente mancata durante `--restore-backup` | Come sopra se il restore era a metà, altrimenti database completo e servizi fermi | Rilanciare lo stesso comando: se il database è incompleto si ferma, dice dove sono i dati di prima e stampa i comandi |
| Rollback fallito dopo lo switch (la versione precedente non parte) | Database già alla versione precedente, `release.previous` ancora presente | `./inventory logs backend`, correggere, poi `scripts/lan-rollback.sh` **senza** `--restore-backup`: completa l'avvio senza rifare il restore. Se risponde "nessun update da annullare" il cambio di versione è già completo (gli script della versione precedente, se più vecchi, tolgono `release.previous` prima dell'avvio): corretta la causa, basta `./inventory start` |
| Anche il rollback automatico fallito | Il messaggio indica il passo | Rilanciare `scripts/lan-rollback.sh`, poi `scripts/lan-rollback.sh --restore-backup`; se non basta, `git checkout --detach <tag precedente>`, `LAN_IMAGE_TAG` in `lan.conf` e `scripts/lan-restore.sh <backup dell'update> --replace-live` (il nome è in `release.previous` e in `releases.log`) |

### 9.6 Prova automatica (drill)

```bash
npm run lan:update-drill          # oppure scripts/lan-update-drill.sh [--with-web] [--keep]
```

Esporta il working tree in un repository temporaneo con tre tag: `drill-v1` (codice attuale),
`drill-v2` (una migrazione che crea una tabella e aggiunge una colonna a `products`, con
downgrade) e `drill-v3` (una migrazione che fallisce). Installa `drill-v1` in un progetto Compose
usa e getta (solo `db`, `migrate`, `backend`, senza porte; con `--with-web` anche nginx su
`127.0.0.1:8445`), carica dati via API e poi: update a `drill-v2`; update a `drill-v3` che deve
fallire lasciando `drill-v2`; altri dati e rollback con downgrade (dati conservati, tabella e
colonna rimosse); di nuovo `drill-v2`, altri dati, un altro backup lo stesso giorno (quello
dell'update deve restare) e rollback con `--restore-backup` (si torna ai dati del backup). Ogni
passo controlla tag in `lan.conf`, checkout, immagine, revisione Alembic, righe per tabella e login con lettura del lotto via API. Il repository reale non viene toccato;
container, volumi e immagini del progetto di prova vengono rimossi. Gira anche nel job CI
`lan-packaging`. I test degli script sono in `scripts/lib/lanRelease.test.mjs`.

## 10. Prova su questa macchina (lan-release-design §7.3)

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

Esito delle prove di PR-10b, PR-10c e PR-10d: [`lan-release-design.md`](lan-release-design.md) §6.1-§6.3.

## 11. Limiti attuali

- Backup non cifrati (§8.1); la destinazione fuori sede è da collegare per ogni installazione (§8.3).
- Timer systemd, avviso `OnFailure` e copia su una destinazione montata provati solo nei test
  (unità generate in una cartella temporanea, `systemctl` simulato): sul server Linux reale
  vanno provati una volta (§8.4).
- Update e rollback provati su questa macchina con tag locali (§9.6); il primo update reale va
  fatto da un tag pubblicato su `main`, con un backup verificato. Il rollback è di un solo passo.
- La build avviene sul server (serve accesso a Docker Hub e npm); per un server isolato le
  immagini vanno costruite altrove e caricate con `docker save`/`docker load` (Q-L7), non ancora
  automatizzato.
- Avvio automatico al boot provato solo con il server Linux reale (Docker Desktop non lo garantisce).
- Immagine OCR `latest` non riproducibile finché il repository OCR non ha un tag (Q-L11).
- `scripts/install-m1b.sh` e `systemd/inventory-backend.service` (installazione sull'host,
  M1B-A) restano come riferimento finché questa installazione non è provata sul server reale.
- `./inventory` e gli script sono bash (macOS e Linux). **Windows è fuori perimetro**; servirebbe:
  esecuzione dentro WSL2 (Ubuntu) con Docker Desktop in modalità WSL2 e il checkout nel filesystem
  Linux (non in `/mnt/c`, per permessi e prestazioni), oppure un wrapper `inventory.ps1` che chiami
  `wsl ./inventory`; in `doctor` i controlli di rete e porte con `Get-NetIPAddress`/`netstat`
  invece di `ip`/`ifconfig`, l'avvio automatico con l'opzione di Docker Desktop e un'attività
  pianificata all'accesso; backup pianificati con l'Utilità di pianificazione invece di systemd o
  cron; firewall di Windows aperto su 443/80 e il port forwarding di WSL2 verso la LAN
  (`networkingMode=mirrored`); fine riga LF forzati (`.gitattributes`) per gli script.
