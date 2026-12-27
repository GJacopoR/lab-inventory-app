#!/usr/bin/env bash
# Prova automatica di update e rollback su un progetto Compose usa e getta (PR-10d).
#
# Uso:
#   scripts/lan-update-drill.sh [--project NOME] [--with-web] [--keep]
#   npm run lan:update-drill
#
# Esporta il working tree di questo repository (file tracciati e nuovi non ignorati) in un
# repository git temporaneo e crea tre tag locali:
#   drill-v1  il codice attuale;
#   drill-v2  + una migrazione (tabella drill_probe e colonna products.drill_flag, con downgrade);
#   drill-v3  + una migrazione che fallisce (divisione per zero).
# Con una cartella di stato temporanea e segreti casuali installa drill-v1 (solo db, migrate e
# backend: nessuna porta pubblicata, niente web né OCR), carica dati via API e poi:
#   1. lan-update.sh drill-v2: revisione, immagine, checkout e dati controllati;
#   2. lan-update.sh drill-v3: deve fallire e lasciare drill-v2 in esercizio;
#   3. dati scritti dopo l'update, poi lan-rollback.sh (alembic downgrade): drill-v1, schema
#      senza tabella e colonna di prova, dati conservati;
#   4. di nuovo drill-v2, altri dati e un altro backup lo stesso giorno (quello dell'update deve
#      restare), poi lan-rollback.sh --restore-backup: drill-v1 con i dati del backup preso
#      dall'update (quelli scritti dopo si perdono, come documentato).
# Ogni passo controlla login e lettura del lotto via API. Con --with-web anche l'immagine web
# (build del frontend, qualche minuto in più) e /ready attraverso nginx, su porte solo locali
# 127.0.0.1:8445 (HTTPS) e 8090 con un certificato autofirmato. Alla fine rimuove container, volumi,
# immagini drill-v* e cartelle temporanee del SOLO progetto di prova (salvo --keep); rifiuta di
# partire se il progetto esiste già. Il repository reale non viene modificato.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

PROJECT="inventory-lan-update-drill"
KEEP=0
WITH_WEB=0
SERVICES="backend"
usage() { sed -n '2,26p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --project) [ -n "${2:-}" ] || fail "--project richiede un valore."; PROJECT="$2"; shift 2 ;;
    --keep) KEEP=1; shift ;;
    --with-web) WITH_WEB=1; SERVICES="backend web"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done
case "$PROJECT" in *-drill) ;; *) fail "--project deve finire con '-drill': $PROJECT" ;; esac
case "$PROJECT" in *[!a-z0-9_-]*) fail "--project non valido: $PROJECT" ;; esac

command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 || fail "Docker non disponibile."
if [ -n "$(docker volume ls -q --filter "label=com.docker.compose.project=$PROJECT")" ] \
  || [ -n "$(docker ps -aq --filter "label=com.docker.compose.project=$PROJECT")" ]; then
  fail "esistono già container o volumi del progetto $PROJECT: non li tocco."
fi

WORK="$(lb_abs_dir "$(mktemp -d "${TMPDIR:-/tmp}/lan-update-drill.XXXXXX")")"
REPO="$WORK/repo"
STATE="$WORK/state"
OUT="$WORK/out"
mkdir -p "$REPO" "$STATE/secrets" "$OUT"
chmod 700 "$STATE" "$STATE/secrets"
DRILL_PASSWORD="$(openssl rand -hex 16)"
export DRILL_PASSWORD

teardown() {
  local code=$?
  if [ "$KEEP" = "1" ]; then
    echo "Progetto $PROJECT e cartella $WORK lasciati (--keep)."
  else
    docker compose -f "$REPO/deploy/lan/compose.yaml" --env-file "$STATE/lan.conf" down -v --remove-orphans >/dev/null 2>&1 || true
    for t in drill-v1 drill-v2 drill-v3; do
      docker image rm "$PROJECT-backend:$t" "$PROJECT-web:$t" >/dev/null 2>&1 || true
    done
    rm -rf -- "$WORK"
  fi
  [ "$code" -eq 0 ] || lb_err "PROVA DI UPDATE E ROLLBACK FALLITA (codice $code)."
  exit "$code"
}
trap teardown EXIT

g() { git -C "$REPO" -c user.name=lan-drill -c user.email=lan-drill@example.invalid -c commit.gpgsign=false -c tag.gpgsign=false "$@"; }
compose() { "$REPO/scripts/lan-compose.sh" --state-dir "$STATE" "$@"; }
db_sql() { compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "$1"' sh "$1" | tr -d '\r'; }
api() { compose exec -T -e DRILL_PASSWORD backend python - "$@" < "$REPO/scripts/lib/lan_drill_api.py"; }
now() { date +%s; }
result() { printf '%-50s %s\n' "$1" "$2" >> "$OUT/summary"; }
# Righe per tabella, senza drill_probe (esiste solo in drill-v2) e refresh_sessions (ogni login
# dei controlli via API ne aggiunge una).
counts() { compose exec -T db sh -c "$(lb_db_counts_script)" sh inventory | tr -d '\r' | grep -v -e '^drill_probe ' -e '^refresh_sessions '; }
expect() {
  local what="$1" got="$2" want="$3"
  [ "$got" = "$want" ] || fail "$what: '$got' invece di '$want'."
}
check_release() {
  local tag="$1" rev="$2"
  expect "LAN_IMAGE_TAG" "$(lb_conf_get "$STATE/lan.conf" LAN_IMAGE_TAG)" "$tag"
  expect "checkout" "$(git -C "$REPO" rev-parse HEAD)" "$(git -C "$REPO" rev-parse "$tag^{commit}")"
  expect "immagine del backend" "$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q backend)")" "$PROJECT-backend:$tag"
  expect "revisione Alembic" "$(db_sql 'SELECT version_num FROM alembic_version')" "$rev"
  api verify "$(cat "$OUT/seed.json")" >/dev/null
  if [ "$WITH_WEB" = "1" ]; then
    expect "immagine di web" "$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q web)")" "$PROJECT-web:$tag"
    expect "/ready attraverso nginx" "$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' https://127.0.0.1:8445/ready)" "200"
  fi
}

# --- Repository temporaneo con tre tag ----------------------------------------------------------
lb_log "Esportazione del working tree in un repository temporaneo"
git -C "$ROOT" ls-files -z --cached --others --exclude-standard \
  | (cd "$ROOT" && xargs -0 sh -c 'for f; do [ -f "$f" ] && printf "%s\0" "$f"; done' sh) \
  | (cd "$ROOT" && tar --null -T - -cf -) | tar -xf - -C "$REPO"
g init -q
g add -A
g commit -q -m "drill v1"
g tag drill-v1

{
  echo "COMPOSE_PROJECT_NAME=$PROJECT"
  echo "LAN_STATE_DIR=$STATE"
  echo "LAN_IMAGE_PREFIX=$PROJECT"
  echo "LAN_IMAGE_TAG=drill-v1"
  echo "LAN_BACKUP_DIR=$STATE/backups"
  if [ "$WITH_WEB" = "0" ]; then
    echo "LAN_SERVER_NAME=drill.invalid"
    echo "LAN_PUBLIC_ORIGIN=https://drill.invalid"
  else
    echo "LAN_SERVER_NAME=localhost"
    echo "LAN_PUBLIC_ORIGIN=https://localhost:8445"
    echo "LAN_HTTPS_PORT=8445"
    echo "LAN_HTTP_PORT=8090"
    echo "LAN_BIND_ADDRESS=127.0.0.1"
  fi
} > "$STATE/lan.conf"
if [ "$WITH_WEB" = "1" ]; then
  mkdir -p "$STATE/certs"
  (umask 077 && openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj "/CN=localhost" \
    -keyout "$STATE/certs/privkey.pem" -out "$STATE/certs/fullchain.pem" >/dev/null 2>&1)
  chmod 644 "$STATE/certs/fullchain.pem"
fi
(
  umask 077
  pw="$(openssl rand -hex 24)"
  printf 'POSTGRES_USER=inventory\nPOSTGRES_DB=inventory\nPOSTGRES_PASSWORD=%s\n' "$pw" > "$STATE/secrets/db"
  printf 'DATABASE_URL=postgresql+asyncpg://inventory:%s@db:5432/inventory\nJWT_SECRET=%s\n' "$pw" "$(openssl rand -hex 32)" > "$STATE/secrets/backend"
)

T0="$(now)"
# shellcheck disable=SC2086
compose build $SERVICES
HEAD_REV="$(docker run --rm "$PROJECT-backend:drill-v1" alembic heads | awk '{print $1}' | head -n 1)"
[ -n "$HEAD_REV" ] || fail "revisione head di drill-v1 non trovata."
result "Build di drill-v1" "$(( $(now) - T0 )) s"

cat > "$REPO/backend/alembic/versions/900_drill_probe.py" <<EOF
"""Migrazione di prova di lan-update-drill.sh (solo nel repository temporaneo)."""
import sqlalchemy as sa
from alembic import op

revision = "900_drill_probe"
down_revision = "$HEAD_REV"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table("drill_probe", sa.Column("id", sa.Integer(), primary_key=True), sa.Column("note", sa.String(50)))
    op.execute("INSERT INTO drill_probe (note) VALUES ('creata da drill-v2')")
    op.add_column("products", sa.Column("drill_flag", sa.Boolean(), nullable=True))


def downgrade() -> None:
    op.drop_column("products", "drill_flag")
    op.drop_table("drill_probe")
EOF
g add -A && g commit -q -m "drill v2" && g tag drill-v2
cat > "$REPO/backend/alembic/versions/901_drill_fail.py" <<'EOF'
"""Migrazione che fallisce, per lan-update-drill.sh (solo nel repository temporaneo)."""
from alembic import op

revision = "901_drill_fail"
down_revision = "900_drill_probe"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("CREATE TABLE drill_should_not_exist (id integer)")
    op.execute("SELECT 1 / 0")


def downgrade() -> None:
    pass
EOF
g add -A && g commit -q -m "drill v3" && g tag drill-v3
g checkout -q --detach drill-v1

# --- Installazione di drill-v1 e dati ------------------------------------------------------------
T0="$(now)"
# shellcheck disable=SC2086
compose up -d --wait --wait-timeout 300 db migrate $SERVICES
api seed > "$OUT/seed.json"
counts > "$OUT/v1.counts"
check_release drill-v1 "$HEAD_REV"
result "drill-v1 installata, dati di esempio" "$(( $(now) - T0 )) s, $(awk '{s+=$2} END {print s}' "$OUT/v1.counts") righe"

# --- 1. Update a drill-v2 -----------------------------------------------------------------------
T0="$(now)"
"$REPO/scripts/lan-update.sh" --state-dir "$STATE" drill-v2 | tee "$OUT/update1.txt"
result "Update drill-v1 -> drill-v2" "$(( $(now) - T0 )) s ($(grep -o 'fermo per [0-9]* s' "$OUT/update1.txt"))"
check_release drill-v2 900_drill_probe
expect "righe dopo l'update" "$(counts)" "$(cat "$OUT/v1.counts")"
expect "dato della migrazione" "$(db_sql 'SELECT note FROM drill_probe')" "creata da drill-v2"
[ -f "$STATE/backups/$(lb_conf_get "$STATE/release.previous" backup)/MANIFEST" ] || fail "backup dell'update assente."
result "  revisione, immagine, checkout, dati, API" "OK (backup $(lb_conf_get "$STATE/release.previous" backup))"

# --- 2. Update fallito a drill-v3 ---------------------------------------------------------------
if "$REPO/scripts/lan-update.sh" --state-dir "$STATE" drill-v3 > "$OUT/update-fail.txt" 2>&1; then
  fail "l'update a drill-v3 (migrazione che fallisce) NON è fallito."
fi
check_release drill-v2 900_drill_probe
expect "tabella della migrazione fallita" "$(db_sql "SELECT count(1) FROM information_schema.tables WHERE table_name = 'drill_should_not_exist'")" "0"
result "Update a drill-v3 con migrazione che fallisce" "rifiutato, drill-v2 resta in esercizio, schema invariato"

# --- 3. Rollback con downgrade ------------------------------------------------------------------
api seed > "$OUT/seed-after-update.json"
counts > "$OUT/v2-extra.counts"
T0="$(now)"
"$REPO/scripts/lan-rollback.sh" --state-dir "$STATE" | tee "$OUT/rollback1.txt"
result "Rollback drill-v2 -> drill-v1 (alembic downgrade)" "$(( $(now) - T0 )) s"
check_release drill-v1 "$HEAD_REV"
expect "colonna products.drill_flag" "$(db_sql "SELECT count(1) FROM information_schema.columns WHERE table_name = 'products' AND column_name = 'drill_flag'")" "0"
expect "tabella drill_probe" "$(db_sql "SELECT count(1) FROM information_schema.tables WHERE table_name = 'drill_probe'")" "0"
expect "righe dopo il rollback (dati scritti dopo l'update conservati)" "$(counts)" "$(cat "$OUT/v2-extra.counts")"
result "  schema, dati scritti dopo l'update, API" "OK (conservati)"

# --- 4. Update e rollback con restore del backup ------------------------------------------------
"$REPO/scripts/lan-update.sh" --state-dir "$STATE" drill-v2 > "$OUT/update2.txt"
check_release drill-v2 900_drill_probe
api seed > /dev/null
UPDATE_BACKUP="$(lb_conf_get "$STATE/release.previous" backup)"
"$REPO/scripts/lan-backup.sh" --state-dir "$STATE" > "$OUT/backup-same-day.txt"
[ -f "$STATE/backups/$UPDATE_BACKUP/MANIFEST" ] || fail "un altro backup lo stesso giorno ha cancellato quello dell'update ($UPDATE_BACKUP)."
result "Altro backup lo stesso giorno" "OK (quello dell'update resta)"
T0="$(now)"
"$REPO/scripts/lan-rollback.sh" --state-dir "$STATE" --restore-backup | tee "$OUT/rollback2.txt"
result "Rollback drill-v2 -> drill-v1 (--restore-backup)" "$(( $(now) - T0 )) s"
check_release drill-v1 "$HEAD_REV"
expect "righe dopo il restore (stato del backup dell'update)" "$(counts)" "$(cat "$OUT/v2-extra.counts")"
result "  stato del backup, dati successivi persi, API" "OK"

echo
echo "=== Prova di update e rollback ($PROJECT): OK ==="
cat "$OUT/summary"
echo "Storico (releases.log):"
sed 's/^/  /' "$STATE/releases.log" | tr '\t' ' '
