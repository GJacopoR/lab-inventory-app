#!/usr/bin/env bash
# Installazione del rilascio in LAN con Docker Compose (PR-10b, docs/release/lan-install.md).
#
# Uso:
#   scripts/lan-install.sh --server-name inventario.example.it [opzioni]
#
# Opzioni:
#   --server-name NOME   Nome con cui i dispositivi raggiungono il server (obbligatorio la prima volta)
#   --state-dir DIR      Cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state)
#   --project NOME       Nome del progetto Compose (default: inventory-lan)
#   --https-port N       Porta HTTPS pubblicata (default: 443)
#   --http-port N        Porta HTTP pubblicata, solo redirect a HTTPS (default: 80)
#   --bind IP            Indirizzo su cui pubblicare le porte (default: 0.0.0.0)
#   --cert-dir DIR       Cartella con fullchain.pem e privkey.pem (default: <stato>/certs)
#   --self-signed        Se mancano i certificati, ne genera uno autofirmato (solo prove)
#   --ocr-image IMG      Immagine del servizio OCR (default: invapp-ocr-service-ocr-service:latest)
#   --ocr-memory M       Limite di memoria del container OCR (default: 4g)
#   --no-admin           Non chiede di creare il primo amministratore
#   --check-permissions  Controlla solo umask e permessi del checkout ed esce (1 se ci sono problemi)
#
# Backup (PR-10c, lan-install.md §8). Le prime tre valgono alla prima installazione (lan.conf):
#   --backup-dir DIR       Cartella dei backup (default: <stato>/backups)
#   --backup-copy-dir DIR  Copia fuori sede, già montata e con il marcatore .lan-backups (default: nessuna)
#   --backup-schedule CAL  Orario del timer, formato OnCalendar di systemd (default: 02:00)
#   --backup-user UTENTE   Utente che esegue il backup, nel gruppo docker (default: chi lancia, anche via sudo)
#   --no-backup-timer      Non installa il timer di backup
#   --install-backup-timer Installa o aggiorna solo il timer (richiede root) ed esce
#   --remove-backup-timer  Rimuove solo il timer (richiede root) ed esce; i backup restano
#   --systemd-dir DIR      Cartella delle unità systemd (default: /etc/systemd/system)
#
# Idempotente: impostazioni, segreti e certificati esistenti non vengono mai sovrascritti.
# I segreti (password del DB, JWT_SECRET) sono generati qui, scritti con permessi 600 in
# <stato>/secrets/ e mai stampati. La password del primo admin si digita nel prompt di
# "python -m app.cli create-user" e non passa da questo script.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAN_COMPOSE="$ROOT/scripts/lan-compose.sh"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
SERVER_NAME=""
PROJECT="inventory-lan"
HTTPS_PORT="443"
HTTP_PORT="80"
BIND_ADDRESS="0.0.0.0"
CERT_DIR=""
SELF_SIGNED=0
OCR_IMAGE="invapp-ocr-service-ocr-service:latest"
OCR_MEMORY="4g"
CREATE_ADMIN=1
BACKUP_DIR_OPT=""
BACKUP_COPY_DIR_OPT=""
BACKUP_SCHEDULE_OPT=""
BACKUP_USER="${SUDO_USER:-$(id -un)}"
BACKUP_TIMER=1
TIMER_ACTION=""
SYSTEMD_DIR="/etc/systemd/system"
SYSTEMD_DIR_SET=0
SYSTEMCTL="${LAN_SYSTEMCTL:-systemctl}"

usage() { sed -n '2,35p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { echo "Errore: $*" >&2; exit 1; }
step() { echo; echo "==> $*"; }

need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }

while [ $# -gt 0 ]; do
  case "$1" in
    --server-name) need_value "$1" "${2:-}"; SERVER_NAME="$2"; shift 2 ;;
    --state-dir) need_value "$1" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
    --project) need_value "$1" "${2:-}"; PROJECT="$2"; shift 2 ;;
    --https-port) need_value "$1" "${2:-}"; HTTPS_PORT="$2"; shift 2 ;;
    --http-port) need_value "$1" "${2:-}"; HTTP_PORT="$2"; shift 2 ;;
    --bind) need_value "$1" "${2:-}"; BIND_ADDRESS="$2"; shift 2 ;;
    --cert-dir) need_value "$1" "${2:-}"; CERT_DIR="$2"; shift 2 ;;
    --self-signed) SELF_SIGNED=1; shift ;;
    --ocr-image) need_value "$1" "${2:-}"; OCR_IMAGE="$2"; shift 2 ;;
    --ocr-memory) need_value "$1" "${2:-}"; OCR_MEMORY="$2"; shift 2 ;;
    --no-admin) CREATE_ADMIN=0; shift ;;
    --check-permissions) TIMER_ACTION="permissions"; shift ;;
    --backup-dir) need_value "$1" "${2:-}"; BACKUP_DIR_OPT="$2"; shift 2 ;;
    --backup-copy-dir) need_value "$1" "${2:-}"; BACKUP_COPY_DIR_OPT="$2"; shift 2 ;;
    --backup-schedule) need_value "$1" "${2:-}"; BACKUP_SCHEDULE_OPT="$2"; shift 2 ;;
    --backup-user) need_value "$1" "${2:-}"; BACKUP_USER="$2"; shift 2 ;;
    --no-backup-timer) BACKUP_TIMER=0; shift ;;
    --install-backup-timer) TIMER_ACTION="install"; shift ;;
    --remove-backup-timer) TIMER_ACTION="remove"; shift ;;
    --systemd-dir) need_value "$1" "${2:-}"; SYSTEMD_DIR="$2"; SYSTEMD_DIR_SET=1; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done

# --- Timer di backup (systemd) --------------------------------------------------------------
# Tre unità con il nome del progetto: <progetto>-backup.service (esegue lan-backup.sh),
# <progetto>-backup.timer (orario LAN_BACKUP_SCHEDULE, Persistent=true) e
# <progetto>-backup-failure.service (OnFailure: messaggio di errore nel journal/syslog).
timer_conf() {
  local conf="$STATE_DIR/lan.conf"
  [ -f "$conf" ] || fail "$conf non trovato: esegui prima l'installazione completa."
  STATE_DIR="$(cd "$STATE_DIR" && pwd)"
  conf="$STATE_DIR/lan.conf"
  T_PROJECT="$(lb_conf_get "$conf" COMPOSE_PROJECT_NAME)"
  T_SCHEDULE="$(lb_conf_get "$conf" LAN_BACKUP_SCHEDULE)"
  T_SCHEDULE="${T_SCHEDULE:-02:00}"
  T_BACKUP_DIR="$(lb_conf_get "$conf" LAN_BACKUP_DIR)"
  T_BACKUP_DIR="${T_BACKUP_DIR:-$STATE_DIR/backups}"
  case "$T_PROJECT" in *[!a-z0-9_-]*|"") fail "COMPOSE_PROJECT_NAME non valido in lan.conf." ;; esac
  case "$T_SCHEDULE" in *[!A-Za-z0-9\ :*/,.~-]*) fail "LAN_BACKUP_SCHEDULE non valido: $T_SCHEDULE" ;; esac
  case "$BACKUP_USER" in *[!A-Za-z0-9._-]*|"") fail "--backup-user non valido: $BACKUP_USER" ;; esac
}
systemd_available() {
  command -v "$SYSTEMCTL" >/dev/null 2>&1 || return 1
  [ -d /run/systemd/system ] || [ "$SYSTEMD_DIR_SET" = "1" ]
}
timer_units() { echo "$T_PROJECT-backup.service $T_PROJECT-backup.timer $T_PROJECT-backup-failure.service"; }
timer_install() {
  local tmp f changed=0
  timer_conf
  [ "$(lb_os)" != Darwin ] || [ "$SYSTEMD_DIR_SET" = "1" ] || fail "su macOS: ./inventory backup-schedule plan, poi install (lan-install.md §8.4)."
  systemd_available || fail "systemd non disponibile: pianifica scripts/lan-backup.sh con cron (lan-install.md §8)."
  [ -d "$SYSTEMD_DIR" ] && [ -w "$SYSTEMD_DIR" ] || fail "$SYSTEMD_DIR non scrivibile: rilancia con sudo."
  tmp="$(mktemp -d)"
  lb_timer_units "$tmp" "$T_PROJECT" "$ROOT" "$STATE_DIR" "$T_SCHEDULE" "$BACKUP_USER" "$T_BACKUP_DIR"
  for f in $(timer_units); do
    if ! cmp -s "$tmp/$f" "$SYSTEMD_DIR/$f"; then
      cp "$tmp/$f" "$SYSTEMD_DIR/$f"
      chmod 644 "$SYSTEMD_DIR/$f"
      changed=1
    fi
  done
  rm -rf -- "$tmp"
  if [ "$changed" = "1" ]; then
    "$SYSTEMCTL" daemon-reload
    echo "Unità del timer scritte in $SYSTEMD_DIR: $(timer_units)."
  else
    echo "Unità del timer già aggiornate."
  fi
  "$SYSTEMCTL" enable --now "$T_PROJECT-backup.timer"
  echo "Timer $T_PROJECT-backup.timer attivo (OnCalendar=$T_SCHEDULE, utente $BACKUP_USER)."
  echo "Prossima esecuzione: systemctl list-timers $T_PROJECT-backup.timer"
}
timer_remove() {
  local f removed=0
  timer_conf
  if [ -f "$SYSTEMD_DIR/$T_PROJECT-backup.timer" ] && command -v "$SYSTEMCTL" >/dev/null 2>&1; then
    "$SYSTEMCTL" disable --now "$T_PROJECT-backup.timer" || true
  fi
  for f in $(timer_units); do
    if [ -f "$SYSTEMD_DIR/$f" ]; then rm -f -- "${SYSTEMD_DIR:?}/$f"; removed=1; fi
  done
  if [ "$removed" = "1" ]; then
    "$SYSTEMCTL" daemon-reload
    echo "Timer di backup rimosso ($(timer_units)). I backup esistenti non sono stati toccati."
  else
    echo "Nessun timer di backup installato per $T_PROJECT."
  fi
}

# --- Umask e permessi del checkout -----------------------------------------------------------
# Con un umask che toglie la lettura agli "altri" (es. 077) git crea file 600 e cartelle 700.
# Le immagini normalizzano i permessi (chmod nei Dockerfile), ma i file restano privati sull'host
# e un aggiornamento (git pull, lan-update.sh) li ricrea così. Avviso chiaro, non blocca.
check_permissions() {
  local um problems=0 private count
  um="$(umask)"
  if [ $(( 8#$um & 8#044 )) -ne 0 ]; then
    problems=1
    echo "ATTENZIONE: umask $um troppo restrittivo: i file creati da git e dagli aggiornamenti non sono"
    echo "  leggibili dagli altri utenti (nei container: app, nginx). Imposta 'umask 022' nella shell"
    echo "  prima di clonare, aggiornare o installare (docs/release/lan-install.md, Permessi)."
  fi
  private="$(find "$ROOT/backend/alembic.ini" "$ROOT/backend/alembic" "$ROOT/backend/app" \
    "$ROOT/deploy/lan/nginx" "$ROOT/public" "$ROOT/src" "$ROOT/index.html" \
    \( -type f ! -perm -o=r \) -o \( -type d ! -perm -o=rx \) 2>/dev/null || true)"
  if [ -n "$private" ]; then
    problems=1
    count="$(printf '%s\n' "$private" | wc -l | tr -d ' ')"
    echo "ATTENZIONE: $count file o cartelle del checkout non sono leggibili dagli altri utenti, es.:"
    printf '%s\n' "$private" | head -n 3 | sed "s#^$ROOT/#  #"
    echo "  Le immagini li rendono leggibili (chmod nei Dockerfile); per allineare il checkout:"
    echo "  chmod -R go+rX \"$ROOT\""
  fi
  [ "$problems" = "0" ] && echo "Permessi: umask $um, file del checkout leggibili."
  return "$problems"
}

if [ "$TIMER_ACTION" = "permissions" ]; then
  check_permissions
  exit $?
fi
if [ -n "$TIMER_ACTION" ]; then
  if [ "$TIMER_ACTION" = "install" ]; then timer_install; else timer_remove; fi
  exit 0
fi

# --- 1. Prerequisiti ------------------------------------------------------------------------
step "Prerequisiti"
command -v docker >/dev/null 2>&1 || fail "docker non trovato (serve Docker Engine con il plugin compose)."
docker compose version >/dev/null 2>&1 || fail "'docker compose' (v2) non disponibile."
docker info >/dev/null 2>&1 || fail "il demone Docker non risponde."
command -v openssl >/dev/null 2>&1 || fail "openssl non trovato (serve per generare i segreti)."
command -v curl >/dev/null 2>&1 || fail "curl non trovato (serve per il controllo finale)."
echo "docker, docker compose, openssl e curl presenti."
check_permissions || true

mkdir -p "$STATE_DIR"
STATE_DIR="$(cd "$STATE_DIR" && pwd)"
chmod 700 "$STATE_DIR"
CONF="$STATE_DIR/lan.conf"

# --- 2. Impostazioni (lan.conf, nessun segreto) ---------------------------------------------
step "Impostazioni: $CONF"
if [ -f "$CONF" ]; then
  echo "lan.conf esistente: non viene modificato (per cambiare impostazioni modificalo a mano)."
  [ -z "$SERVER_NAME" ] || echo "Nota: --server-name e le altre opzioni valgono solo alla prima installazione."
else
  [ -n "$SERVER_NAME" ] || fail "--server-name è obbligatorio alla prima installazione."
  case "$SERVER_NAME" in
    *[!A-Za-z0-9.-]*) fail "--server-name non valido: solo lettere, cifre, punti e trattini." ;;
  esac
  case "$PROJECT" in
    *[!a-z0-9_-]*|"") fail "--project non valido: solo minuscole, cifre, '-' e '_'." ;;
  esac
  for p in "$HTTPS_PORT" "$HTTP_PORT"; do
    case "$p" in ''|*[!0-9]*) fail "porta non valida: $p" ;; esac
  done
  if [ "$HTTPS_PORT" = "443" ]; then ORIGIN="https://$SERVER_NAME"; else ORIGIN="https://$SERVER_NAME:$HTTPS_PORT"; fi
  {
    echo "# Impostazioni del rilascio in LAN (generate da scripts/lan-install.sh). Nessun segreto qui."
    echo "COMPOSE_PROJECT_NAME=$PROJECT"
    echo "LAN_STATE_DIR=$STATE_DIR"
    echo "LAN_SERVER_NAME=$SERVER_NAME"
    echo "LAN_PUBLIC_ORIGIN=$ORIGIN"
    echo "LAN_HTTPS_PORT=$HTTPS_PORT"
    echo "LAN_HTTP_PORT=$HTTP_PORT"
    echo "LAN_BIND_ADDRESS=$BIND_ADDRESS"
    echo "LAN_IMAGE_PREFIX=$PROJECT"
    # Tag delle immagini: il tag di rilascio se il checkout è esattamente su un tag valido
    # (PR-10d, lan-update.sh), altrimenti "local".
    release_tag="$(git -C "$ROOT" describe --exact-match --tags HEAD 2>/dev/null || true)"
    case "$release_tag" in ''|.*|-*|*[!A-Za-z0-9._-]*) release_tag="local" ;; esac
    echo "LAN_IMAGE_TAG=$release_tag"
    echo "LAN_OCR_IMAGE=$OCR_IMAGE"
    echo "LAN_OCR_MEMORY=$OCR_MEMORY"
    if [ -n "$CERT_DIR" ]; then echo "LAN_CERT_DIR=$(cd "$CERT_DIR" && pwd)"; fi
    echo "# Backup (scripts/lan-backup.sh, lan-install.md §8). Copia fuori sede: cartella già montata"
    echo "# con il marcatore .lan-backups; vuota = nessuna copia."
    echo "LAN_BACKUP_DIR=${BACKUP_DIR_OPT:-$STATE_DIR/backups}"
    echo "LAN_BACKUP_COPY_DIR=$BACKUP_COPY_DIR_OPT"
    echo "LAN_BACKUP_KEEP_DAILY=14"
    echo "LAN_BACKUP_KEEP_WEEKLY=8"
    echo "LAN_BACKUP_SCHEDULE=${BACKUP_SCHEDULE_OPT:-02:00}"
    echo "# Ore senza un backup riuscito dopo le quali status, doctor e l'agente macOS avvisano."
    echo "LAN_BACKUP_ALERT_HOURS=36"
    echo "# Etichette delle preparazioni (PR-12a): codice stabilimento stampato in etichetta e"
    echo "# prefisso dei codici lotto (<prefisso>AAAAMMGG-NN). Dopo una modifica: lan-compose.sh up -d backend."
    echo "LAN_LABEL_PLANT_CODE="
    echo "LAN_LOT_CODE_PREFIX=L"
  } > "$CONF"
  chmod 644 "$CONF"
  echo "lan.conf creato."
fi

# Rilegge le impostazioni effettive (file esistente o appena scritto). Solo chiavi LAN_* e il
# nome del progetto; il file non contiene segreti.
conf_get() { sed -n "s/^$1=//p" "$CONF" | tail -n 1; }
PROJECT="$(conf_get COMPOSE_PROJECT_NAME)"
SERVER_NAME="$(conf_get LAN_SERVER_NAME)"
HTTPS_PORT="$(conf_get LAN_HTTPS_PORT)"
BIND_ADDRESS="$(conf_get LAN_BIND_ADDRESS)"
OCR_IMAGE="$(conf_get LAN_OCR_IMAGE)"
CERT_DIR="$(conf_get LAN_CERT_DIR)"
[ -n "$CERT_DIR" ] || CERT_DIR="$STATE_DIR/certs"

# --- 3. Segreti -----------------------------------------------------------------------------
step "Segreti: $STATE_DIR/secrets (permessi 600, mai stampati)"
mkdir -p "$STATE_DIR/secrets"
chmod 700 "$STATE_DIR/secrets"
DB_SECRETS="$STATE_DIR/secrets/db"
BACKEND_SECRETS="$STATE_DIR/secrets/backend"
if [ -f "$DB_SECRETS" ] && [ -f "$BACKEND_SECRETS" ]; then
  echo "Segreti esistenti: non vengono rigenerati."
elif [ -f "$DB_SECRETS" ] || [ -f "$BACKEND_SECRETS" ]; then
  fail "trovato solo uno dei file in $STATE_DIR/secrets: ripristinalo dal backup, non viene rigenerato."
else
  (
    umask 077
    db_password="$(openssl rand -hex 24)"
    jwt_secret="$(openssl rand -hex 32)"
    {
      echo "POSTGRES_USER=inventory"
      echo "POSTGRES_DB=inventory"
      echo "POSTGRES_PASSWORD=$db_password"
    } > "$DB_SECRETS"
    {
      echo "DATABASE_URL=postgresql+asyncpg://inventory:$db_password@db:5432/inventory"
      echo "JWT_SECRET=$jwt_secret"
    } > "$BACKEND_SECRETS"
  )
  chmod 600 "$DB_SECRETS" "$BACKEND_SECRETS"
  echo "Generati: password del DB (48 caratteri esadecimali) e JWT_SECRET (64)."
fi

# --- 4. Certificati -------------------------------------------------------------------------
step "Certificati: $CERT_DIR"
if [ -f "$CERT_DIR/fullchain.pem" ] && [ -f "$CERT_DIR/privkey.pem" ]; then
  echo "fullchain.pem e privkey.pem presenti."
elif [ "$SELF_SIGNED" = "1" ]; then
  mkdir -p "$CERT_DIR"
  (
    umask 077
    openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
      -keyout "$CERT_DIR/privkey.pem" -out "$CERT_DIR/fullchain.pem" \
      -subj "/CN=$SERVER_NAME" \
      -addext "subjectAltName=DNS:$SERVER_NAME,DNS:localhost,IP:127.0.0.1" >/dev/null 2>&1
  ) || fail "generazione del certificato autofirmato non riuscita."
  chmod 644 "$CERT_DIR/fullchain.pem"
  echo "Certificato AUTOFIRMATO generato (30 giorni): solo per prove, i browser lo segnalano come non fidato"
  echo "e il service worker non si registra. In esercizio usa Let's Encrypt o una CA interna (lan-install.md)."
else
  fail "mancano $CERT_DIR/fullchain.pem e privkey.pem. Copiali lì (vedi docs/release/lan-install.md) o, solo per prove, usa --self-signed."
fi

# --- 5. Immagine OCR ------------------------------------------------------------------------
step "Immagine OCR: $OCR_IMAGE"
if docker image inspect "$OCR_IMAGE" >/dev/null 2>&1; then
  echo "Presente."
else
  fail "immagine $OCR_IMAGE assente: costruiscila nel repository invapp-ocr-service (docs/release/lan-install.md)."
fi

# --- 6. Build e avvio -----------------------------------------------------------------------
step "Build delle immagini backend e web (progetto $PROJECT)"
"$LAN_COMPOSE" --state-dir "$STATE_DIR" build backend migrate web

step "Avvio: db, migrazioni (alembic upgrade head), backend, web"
"$LAN_COMPOSE" --state-dir "$STATE_DIR" up -d --wait --wait-timeout 300 db migrate backend web

# L'OCR non blocca l'installazione: il backend funziona anche senza (l'estrazione risponde 502
# "Servizio OCR non raggiungibile" finché l'OCR non è pronto). Al primo avvio scarica i modelli e può impiegare alcuni minuti.
step "Avvio: ocr"
"$LAN_COMPOSE" --state-dir "$STATE_DIR" up -d ocr

# --- 7. Controllo finale --------------------------------------------------------------------
step "Controllo: /ready attraverso nginx"
check_host="$BIND_ADDRESS"
[ "$check_host" = "0.0.0.0" ] && check_host="127.0.0.1"
code="$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://$check_host:$HTTPS_PORT/ready" || true)"
[ "$code" = "200" ] || fail "/ready ha risposto '$code' invece di 200. Log: scripts/lan-compose.sh --state-dir $STATE_DIR logs --tail 100 backend"
ready_body="$(curl -sk --max-time 10 "https://$check_host:$HTTPS_PORT/ready" || true)"
echo "/ready: 200 ($ready_body)."
case "$ready_body" in
  *'"ocr":true'*|*'"ocr": true'*) ;;
  *) echo "Nota: l'OCR non è ancora pronto (al primo avvio scarica i modelli). Controlla con:"
     echo "  scripts/lan-compose.sh --state-dir $STATE_DIR ps ocr" ;;
esac

# --- 8. Primo amministratore ----------------------------------------------------------------
if [ "$CREATE_ADMIN" = "1" ]; then
  step "Primo amministratore"
  if [ -t 0 ] && [ -t 1 ]; then
    printf "Creare ora un utente con 'python -m app.cli create-user'? [s/N] "
    read -r answer
    case "$answer" in
      s|S|si|sì|SI|Sì)
        # Un utente già presente o una password rifiutata non fermano l'installazione.
        "$LAN_COMPOSE" --state-dir "$STATE_DIR" run --rm --no-deps backend python -m app.cli create-user \
          || echo "Nessun utente creato (motivo qui sopra). Più tardi: ./inventory --state-dir $STATE_DIR users add" ;;
      *) echo "Saltato." ;;
    esac
  else
    echo "Terminale non interattivo: crea l'admin con"
    echo "  scripts/lan-compose.sh --state-dir $STATE_DIR run --rm --no-deps backend python -m app.cli create-user"
  fi
fi

# --- 9. Timer di backup ---------------------------------------------------------------------
step "Timer di backup"
if [ "$BACKUP_TIMER" = "0" ]; then
  echo "Saltato (--no-backup-timer). Backup a mano: scripts/lan-backup.sh --state-dir $STATE_DIR"
elif [ "$(lb_os)" = Darwin ] && [ "$SYSTEMD_DIR_SET" = "0" ]; then
  echo "ATTENZIONE: il backup NON è ancora pianificato. Su macOS si attiva a parte (lan-install.md §8.4):"
  echo "  scripts/lan-backup-macos.sh --state-dir $STATE_DIR plan      # mostra cosa installa"
  echo "  scripts/lan-backup-macos.sh --state-dir $STATE_DIR install"
elif ! systemd_available; then
  echo "systemd non disponibile su questo sistema: timer non installato."
  echo "Pianifica il backup con cron (lan-install.md §8): scripts/lan-backup.sh --state-dir $STATE_DIR"
elif [ ! -w "$SYSTEMD_DIR" ]; then
  echo "Per installare il timer servono i permessi di root:"
  echo "  sudo scripts/lan-install.sh --state-dir $STATE_DIR --install-backup-timer"
else
  timer_install
fi

echo
echo "Installazione completata: https://$SERVER_NAME$( [ "$HTTPS_PORT" = "443" ] || echo ":$HTTPS_PORT" )/"
echo "Stato: scripts/lan-compose.sh --state-dir $STATE_DIR ps"
