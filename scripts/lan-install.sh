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
#
# Idempotente: impostazioni, segreti e certificati esistenti non vengono mai sovrascritti.
# I segreti (password del DB, JWT_SECRET) sono generati qui, scritti con permessi 600 in
# <stato>/secrets/ e mai stampati. La password del primo admin si digita nel prompt di
# "python -m app.cli create-user" e non passa da questo script.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LAN_COMPOSE="$ROOT/scripts/lan-compose.sh"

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

usage() { sed -n '2,24p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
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
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done

# --- 1. Prerequisiti ------------------------------------------------------------------------
step "Prerequisiti"
command -v docker >/dev/null 2>&1 || fail "docker non trovato (serve Docker Engine con il plugin compose)."
docker compose version >/dev/null 2>&1 || fail "'docker compose' (v2) non disponibile."
docker info >/dev/null 2>&1 || fail "il demone Docker non risponde."
command -v openssl >/dev/null 2>&1 || fail "openssl non trovato (serve per generare i segreti)."
command -v curl >/dev/null 2>&1 || fail "curl non trovato (serve per il controllo finale)."
echo "docker, docker compose, openssl e curl presenti."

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
    echo "LAN_IMAGE_TAG=local"
    echo "LAN_OCR_IMAGE=$OCR_IMAGE"
    echo "LAN_OCR_MEMORY=$OCR_MEMORY"
    if [ -n "$CERT_DIR" ]; then echo "LAN_CERT_DIR=$(cd "$CERT_DIR" && pwd)"; fi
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
        "$LAN_COMPOSE" --state-dir "$STATE_DIR" run --rm --no-deps backend python -m app.cli create-user ;;
      *) echo "Saltato." ;;
    esac
  else
    echo "Terminale non interattivo: crea l'admin con"
    echo "  scripts/lan-compose.sh --state-dir $STATE_DIR run --rm --no-deps backend python -m app.cli create-user"
  fi
fi

echo
echo "Installazione completata: https://$SERVER_NAME$( [ "$HTTPS_PORT" = "443" ] || echo ":$HTTPS_PORT" )/"
echo "Stato: scripts/lan-compose.sh --state-dir $STATE_DIR ps"
