#!/usr/bin/env bash
# Prova automatica di backup e restore su un progetto Compose usa e getta (PR-10c).
#
# Uso:
#   scripts/lan-backup-drill.sh [--project NOME] [--image-prefix P --image-tag T] [--scale N] [--keep]
#   npm run lan:backup-drill
#
# Crea un progetto Compose separato (default inventory-lan-drill) con una cartella di stato
# temporanea e segreti casuali, avvia SOLO db, migrate e backend (nessuna porta pubblicata, niente
# web né OCR), poi:
#   1. dati di esempio via API (utente, fornitore, prodotto, lotto, movimento, 2 documenti);
#   2. fotografia "prima": righe per tabella, revisione Alembic, sha256 di ogni upload;
#   3. controllo pianificato (lan-backup-watch.sh) con l'ambiente minimo di launchd: fa il primo
#      backup e alla seconda esecuzione non fa nulla; poi lan-backup.sh e lan-backup.sh --verify;
#   4. lan-restore.sh --check (prova non distruttiva) e rifiuti attesi (DB in uso, percorso esterno);
#   5. lan-restore.sh --replace-live con il DB presente (backup di sicurezza preventivo);
#   6. distruzione del DB e degli upload, poi lan-restore.sh --replace-live;
#   7. fotografia "dopo" uguale a "prima", login e lettura del lotto e dei documenti via API.
# Prima del backup, dopo il backup e dopo ogni restore crea una preparazione: nessun codice lotto
# già "stampato" si deve ripetere (D61).
# Alla fine rimuove container, rete, volumi e cartella di stato del SOLO progetto di prova
# (a meno di --keep). Rifiuta di partire se esistono già volumi con quel nome di progetto.
#
# Opzioni:
#   --project NOME       Nome del progetto Compose; deve finire con "-drill" (default: inventory-lan-drill)
#   --image-prefix P     Usa immagini già costruite P-backend:T (es. quelle della CI); altrimenti build
#   --image-tag T        Tag delle immagini (default: local)
#   --scale N            Aggiunge N prodotti con lotto e movimento e N/50 documenti da 1 MB
#                        casuali, per misurare tempi e dimensioni (default: 0)
#   --keep               Non rimuove progetto e cartella di stato alla fine (per ispezionarli)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

PROJECT="inventory-lan-drill"
IMAGE_PREFIX=""
IMAGE_TAG="local"
KEEP=0
SCALE=0

usage() { sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }

while [ $# -gt 0 ]; do
  case "$1" in
    --project) need_value "$1" "${2:-}"; PROJECT="$2"; shift 2 ;;
    --image-prefix) need_value "$1" "${2:-}"; IMAGE_PREFIX="$2"; shift 2 ;;
    --image-tag) need_value "$1" "${2:-}"; IMAGE_TAG="$2"; shift 2 ;;
    --scale) need_value "$1" "${2:-}"; SCALE="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done

case "$PROJECT" in
  *-drill) ;;
  *) fail "--project deve finire con '-drill' (progetto usa e getta): $PROJECT" ;;
esac
case "$PROJECT" in *[!a-z0-9_-]*) fail "--project non valido: $PROJECT" ;; esac

lb_is_uint "$SCALE" || fail "--scale non valido: $SCALE"
command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || fail "Docker non disponibile."
command -v openssl >/dev/null 2>&1 || fail "openssl non trovato."
if [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ] \
  || [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]; then
  fail "esistono già container o volumi del progetto $PROJECT: non li tocco. Rimuovili a mano se sono di una prova precedente."
fi

STATE="$(mktemp -d "${TMPDIR:-/tmp}/lan-drill.XXXXXX")"
STATE="$(lb_abs_dir "$STATE")"
WORK="$STATE/work"
mkdir -p "$STATE/secrets" "$WORK"
chmod 700 "$STATE" "$STATE/secrets"
PREFIX="${IMAGE_PREFIX:-$PROJECT}"
{
  echo "COMPOSE_PROJECT_NAME=$PROJECT"
  echo "LAN_STATE_DIR=$STATE"
  echo "LAN_SERVER_NAME=drill.invalid"
  echo "LAN_PUBLIC_ORIGIN=https://drill.invalid"
  echo "LAN_IMAGE_PREFIX=$PREFIX"
  echo "LAN_IMAGE_TAG=$IMAGE_TAG"
  echo "LAN_BACKUP_DIR=$STATE/backups"
  echo "LAN_BACKUP_COPY_DIR=$STATE/offsite"
  echo "LAN_BACKUP_KEEP_DAILY=14"
  echo "LAN_BACKUP_KEEP_WEEKLY=8"
} > "$STATE/lan.conf"
# Copia "fuori sede" simulata: una cartella locale già preparata con il marcatore.
mkdir -p "$STATE/offsite"
echo "drill" > "$STATE/offsite/$LB_MARKER"
(
  umask 077
  pw="$(openssl rand -hex 24)"
  printf 'POSTGRES_USER=inventory\nPOSTGRES_DB=inventory\nPOSTGRES_PASSWORD=%s\n' "$pw" > "$STATE/secrets/db"
  printf 'DATABASE_URL=postgresql+asyncpg://inventory:%s@db:5432/inventory\nJWT_SECRET=%s\n' "$pw" "$(openssl rand -hex 32)" > "$STATE/secrets/backend"
)
DRILL_PASSWORD="$(openssl rand -hex 16)"
export DRILL_PASSWORD

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE" "$@"; }
db_sh() { compose exec -T db sh -c "$@"; }
api() { compose exec -T -e DRILL_PASSWORD backend python - "$@" < "$ROOT/scripts/lib/lan_drill_api.py"; }

teardown() {
  local code=$?
  if [ "$KEEP" = "1" ]; then
    echo "Progetto $PROJECT e cartella $STATE lasciati (--keep). Per rimuoverli:"
    echo "  docker compose -f deploy/lan/compose.yaml --env-file $STATE/lan.conf down -v ; rm -rf $STATE"
  else
    # Solo il progetto creato da questa prova (controllato all'inizio che non esistesse).
    docker compose -f "$ROOT/deploy/lan/compose.yaml" --env-file "$STATE/lan.conf" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf -- "$STATE"
  fi
  [ "$code" -eq 0 ] || lb_err "PROVA DI RESTORE FALLITA (codice $code)."
  exit "$code"
}
trap teardown EXIT

declare_result() { printf '%-44s %s\n' "$1" "$2" >> "$WORK/summary"; }
now() { date +%s; }

# Crea una preparazione e controlla che il codice lotto della sua etichetta sia nuovo.
print_label() {
  local code
  code="$(api prepare "$(cat "$WORK/seed.json")" | tr -d '\r')"
  [ -n "$code" ] || fail "preparazione senza codice lotto ($1)."
  if grep -qxF -- "$code" "$WORK/labels"; then fail "codice lotto $code già stampato e ripetuto $1."; fi
  echo "$code" >> "$WORK/labels"
  lb_log "Etichetta $1: $code"
}

# Senza lot_code_counters: dopo un restore ha apposta più giorni di prima (lan-restore.sh, D61).
snapshot() {
  db_sh "$(lb_db_counts_script)" sh inventory | tr -d '\r' | grep -v '^lot_code_counters ' > "$WORK/$1.counts"
  db_sh 'psql -U "$POSTGRES_USER" -d inventory -Atc "SELECT version_num FROM alembic_version"' | tr -d '\r' > "$WORK/$1.revision"
  compose exec -T backend sh -c 'cd /data/uploads && find . -type f -exec sha256sum {} + | sort -k 2' | tr -d '\r' > "$WORK/$1.uploads"
}

compare_snapshots() {
  local a="$1" b="$2" k
  for k in counts revision uploads; do
    cmp -s "$WORK/$a.$k" "$WORK/$b.$k" || { diff "$WORK/$a.$k" "$WORK/$b.$k" >&2 || true; fail "$k diversi tra '$a' e '$b'."; }
  done
}

# --- Avvio --------------------------------------------------------------------------------------
T0="$(now)"
if [ -z "$IMAGE_PREFIX" ]; then
  lb_log "Build dell'immagine backend ($PREFIX-backend:$IMAGE_TAG)"
  compose build backend
fi
lb_log "Avvio di db, migrate e backend del progetto $PROJECT (nessuna porta pubblicata)"
compose up -d --wait --wait-timeout 300 db migrate backend
declare_result "Avvio dello stack (db, migrate, backend)" "$(( $(now) - T0 )) s"

# --- 1-2. Dati di esempio e fotografia ----------------------------------------------------------
T0="$(now)"
api seed "$SCALE" > "$WORK/seed.json"
declare_result "Dati di esempio (scala $SCALE)" "$(( $(now) - T0 )) s"
lb_log "Dati di esempio creati: $(sed 's/"documents".*//' "$WORK/seed.json")..."
: > "$WORK/labels"
print_label "prima del backup"
snapshot before
declare_result "Tabelle / righe prima" "$(grep -c . "$WORK/before.counts") / $(awk '{s+=$2} END {print s}' "$WORK/before.counts")"
declare_result "Upload prima" "$(grep -c . "$WORK/before.uploads") file"

# --- 3. Controllo pianificato, backup e verifica ------------------------------------------------
# Come lo lancia launchd: nessuna variabile della shell, solo HOME e un PATH ridotto.
watch() {
  env -i HOME="$HOME" PATH="$(dirname "$(command -v docker)"):/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" \
    LAN_OSASCRIPT=/nonexistent /bin/bash "$ROOT/scripts/lan-backup-watch.sh" --state-dir "$STATE"
}
T0="$(now)"
watch || fail "il controllo pianificato non ha fatto il backup mancante."
[ "$(lb_list_valid "$STATE/backups" | wc -l | tr -d ' ')" = 1 ] || fail "atteso un backup dal controllo pianificato."
[ -z "$(watch)" ] || fail "il controllo pianificato ha rifatto un backup già presente."
[ "$(lb_list_valid "$STATE/backups" | wc -l | tr -d ' ')" = 1 ] || fail "backup in più dal controllo pianificato."
declare_result "Controllo pianificato (ambiente di launchd)" "backup fatto una volta, $(( $(now) - T0 )) s"

T0="$(now)"
"$ROOT/scripts/lan-backup.sh" --state-dir "$STATE"
declare_result "Backup (lan-backup.sh)" "$(( $(now) - T0 )) s"
BACKUP="$(cat "$STATE/backups/LAST_SUCCESS")"
declare_result "Dimensione del backup" "dump $(lb_conf_get "$STATE/backups/$BACKUP/MANIFEST" db_dump_bytes) B, upload $(lb_conf_get "$STATE/backups/$BACKUP/MANIFEST" uploads_bytes) B"
[ -d "$STATE/offsite/$BACKUP" ] || fail "copia fuori sede assente."
declare_result "Copia fuori sede (cartella simulata)" "presente e verificata"
"$ROOT/scripts/lan-backup.sh" --state-dir "$STATE" --verify "$BACKUP"
"$ROOT/scripts/lan-backup.sh" --state-dir "$STATE" --verify "$STATE/offsite/$BACKUP"

# --- 4. Prova non distruttiva e rifiuti ---------------------------------------------------------
T0="$(now)"
"$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$BACKUP" --check
declare_result "Prova di restore (--check)" "$(( $(now) - T0 )) s"
snapshot after-check
compare_snapshots before after-check
if "$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$BACKUP" --target-db inventory >/dev/null 2>&1; then
  fail "restore sul DB in uso con --target-db NON rifiutato."
fi
if "$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$BACKUP" >/dev/null 2>&1; then
  fail "restore senza modalità NON rifiutato."
fi
mkdir -p "$WORK/outside/$BACKUP"
if "$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$WORK/outside/$BACKUP" --check >/dev/null 2>&1; then
  fail "backup fuori dalle cartelle dei backup NON rifiutato."
fi
declare_result "Rifiuti (DB in uso, nessuna modalità, percorso esterno)" "3/3"

# --- 5. Sostituzione con il DB presente (backup di sicurezza) ----------------------------------
print_label "dopo il backup"
print_label "dopo il backup"
T0="$(now)"
"$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$BACKUP" --replace-live
declare_result "Restore --replace-live con DB presente" "$(( $(now) - T0 )) s"
SAFETY="$(cat "$STATE/backups/LAST_SUCCESS")"
[ "$SAFETY" != "$BACKUP" ] && [ -d "$STATE/backups/$SAFETY" ] || fail "backup di sicurezza non creato."
declare_result "Backup di sicurezza preventivo" "$SAFETY"
snapshot after-replace
compare_snapshots before after-replace
print_label "dopo il restore con DB presente"

# --- 6. Distruzione e restore -------------------------------------------------------------------
lb_log "Distruzione: DB inventory cancellato, upload svuotati"
compose stop backend
db_sh 'dropdb -U "$POSTGRES_USER" --force inventory'
compose run --rm --no-deps -T --entrypoint sh backend -c 'find /data/uploads -mindepth 1 -delete'
[ -z "$(db_sh "psql -U \"\$POSTGRES_USER\" -d postgres -Atc \"SELECT 1 FROM pg_database WHERE datname = 'inventory'\"" | tr -d '\r')" ] || fail "il DB non è stato cancellato."
# Come dopo un guasto reale il backend resta fermo (senza DB la migrazione fallirebbe): il restore
# non lo riavvia e lo si avvia dopo.
T0="$(now)"
"$ROOT/scripts/lan-restore.sh" --state-dir "$STATE" "$BACKUP" --replace-live
declare_result "Restore dopo la distruzione (--replace-live)" "$(( $(now) - T0 )) s"
compose up -d --wait --wait-timeout 300 backend

# --- 7. Confronto e lettura via API -------------------------------------------------------------
snapshot after-disaster
compare_snapshots before after-disaster
declare_result "Righe, revisione Alembic, sha256 upload" "identici a prima"
api verify "$(cat "$WORK/seed.json")" > "$WORK/verify.txt"
declare_result "API dopo il restore" "$(cat "$WORK/verify.txt")"
print_label "dopo il restore con DB perso"
declare_result "Codici lotto stampati, tutti diversi" "$(tr '\n' ' ' < "$WORK/labels")"

echo
echo "=== Prova di backup e restore ($PROJECT): OK ==="
cat "$WORK/summary"
echo "Revisione Alembic: $(cat "$WORK/before.revision")"
echo "Righe per tabella:"
sed 's/^/  /' "$WORK/before.counts"
