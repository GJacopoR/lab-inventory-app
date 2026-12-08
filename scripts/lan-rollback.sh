#!/usr/bin/env bash
# Rollback dell'ultimo update del rilascio in LAN (PR-10d, docs/release/lan-install.md §9).
#
# Uso:
#   scripts/lan-rollback.sh [--state-dir DIR] [--restore-backup] [--wait-timeout S]
#
# Torna alla versione registrata in release.previous dall'ultimo update (un passo solo: dopo
# il rollback release.previous viene rimosso). Prima di cambiare qualcosa esegue un backup di
# sicurezza dello stato attuale.
#
# Schema del database:
#   - revisione Alembic uguale a quella della versione precedente: cambiano solo codice e
#     immagini, i dati restano tutti;
#   - revisione diversa (l'update ha applicato migrazioni), default: "alembic downgrade" alla
#     revisione precedente con l'immagine ATTUALE (che contiene le migrazioni da annullare). I dati
#     scritti dopo l'update restano, tranne quelli nelle colonne o tabelle che il downgrade
#     elimina. Se il downgrade fallisce lo schema resta com'era e riparte la versione attuale;
#   - --restore-backup: invece del downgrade ripristina il backup preso dall'update
#     (scripts/lan-restore.sh --replace-live). Si perdono i dati scritti dopo l'update.
#
# Le immagini della versione precedente (<prefisso>-backend:<tag>) di solito sono ancora sul
# server; se mancano vengono ricostruite dal commit registrato.
#
# Opzioni:
#   --state-dir DIR        Cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state)
#   --restore-backup       Ripristina il backup dell'update invece di "alembic downgrade"
#   --wait-timeout S       Attesa massima dei controlli di salute in secondi (default: 300)
set -euo pipefail

# shellcheck source=lib/lan-release-lib.sh
. "$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/lib/lan-release-lib.sh"
lr_reexec "$@"
ROOT="$LAN_RELEASE_ROOT"
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$HERE/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
RESTORE_BACKUP=0
WAIT_TIMEOUT=300

usage() { sed -n '2,29p' "$HERE/lan-rollback.sh" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }
step() { echo; lb_log "==> $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) need_value "$1" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
    --restore-backup) RESTORE_BACKUP=1; shift ;;
    --wait-timeout) need_value "$1" "${2:-}"; WAIT_TIMEOUT="$2"; shift 2 ;;
    -h|--help) usage; lr_cleanup_reexec; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done
lb_is_uint "$WAIT_TIMEOUT" || fail "--wait-timeout non valido: $WAIT_TIMEOUT"

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || fail "$CONF non trovato: esegui prima scripts/lan-install.sh."
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
PREV="$STATE_DIR/release.previous"
[ -f "$PREV" ] || fail "nessun update da annullare ($PREV assente): il rollback torna solo alla versione dell'ultimo update."
PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
PREFIX="$(lb_conf_get "$CONF" LAN_IMAGE_PREFIX)"
PREFIX="${PREFIX:-inventory-lan}"
CUR_TAG="$(lb_conf_get "$CONF" LAN_IMAGE_TAG)"
PREV_TAG="$(lb_conf_get "$PREV" tag)"
PREV_COMMIT="$(lb_conf_get "$PREV" commit)"
PREV_REV="$(lb_conf_get "$PREV" revision)"
PREV_BACKUP="$(lb_conf_get "$PREV" backup)"
lr_valid_tag "$PREV_TAG" || fail "tag non valido in release.previous: '$PREV_TAG'."
case "$PREV_COMMIT" in ''|*[!0-9a-f]*) fail "commit non valido in release.previous." ;; esac

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }
db_sh() { compose exec -T db sh -c "$@"; }
running() { [ -n "$(compose ps --status running -q "$1" 2>/dev/null)" ]; }
has_container() { [ -n "$(compose ps -a -q "$1" 2>/dev/null)" ]; }
db_revision() { db_sh 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT version_num FROM alembic_version"' | tr -d '\r' | head -n 1; }

step "Rollback del progetto $PROJECT: $CUR_TAG -> $PREV_TAG"
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "$ROOT non è un repository git."
lr_git_clean "$ROOT" || fail "il repository $ROOT ha modifiche ai file tracciati: annullale o salvale prima."
git -C "$ROOT" cat-file -e "$PREV_COMMIT^{commit}" 2>/dev/null || fail "il commit $PREV_COMMIT della versione precedente non è nel repository."
CUR_COMMIT="$(git -C "$ROOT" rev-parse HEAD)"

lb_lock_acquire "$STATE_DIR" || exit 1
STEP="avvio"
BUILD_DIR="$STATE_DIR/.build-$PREV_TAG"
on_exit() {
  local code=$?
  rm -rf -- "$BUILD_DIR"
  lb_lock_release "$STATE_DIR"
  if [ "$code" -ne 0 ]; then
    lr_log_release "$STATE_DIR" rollback "$CUR_TAG" "$PREV_TAG" "fallito: $STEP"
    lb_err "rollback a $PREV_TAG non riuscito al passo '$STEP'."
  fi
  lr_cleanup_reexec
  exit "$code"
}
trap on_exit EXIT

running db || fail "il container db del progetto $PROJECT non è in esecuzione."
SERVICES="backend"
if has_container web; then SERVICES="backend web"; fi

# --- Immagini della versione precedente -----------------------------------------------------------
STEP="immagini di $PREV_TAG"
missing=""
for s in $SERVICES; do
  docker image inspect "$PREFIX-$s:$PREV_TAG" >/dev/null 2>&1 || missing="$missing $s"
done
if [ -n "$missing" ]; then
  lb_log "Immagini di $PREV_TAG assenti per:$missing. Le ricostruisco dal commit $PREV_COMMIT."
  rm -rf -- "$BUILD_DIR"
  lr_export_tree "$ROOT" "$PREV_COMMIT" "$BUILD_DIR"
  # shellcheck disable=SC2086
  (cd "$BUILD_DIR" && LAN_IMAGE_TAG="$PREV_TAG" docker compose -f "$BUILD_DIR/deploy/lan/compose.yaml" --env-file "$CONF" build $missing)
fi

CUR_REV="$(db_revision)"
RESTART=""
for s in $SERVICES; do if running "$s"; then RESTART="$RESTART $s"; fi; done

switch_release() {
  lr_conf_set "$CONF" LAN_IMAGE_TAG "$PREV_TAG"
  git -C "$ROOT" checkout --quiet --detach "$PREV_COMMIT"
  {
    echo "tag=$PREV_TAG"
    echo "commit=$PREV_COMMIT"
    echo "revision=$PREV_REV"
    echo "installed_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "note=rollback da $CUR_TAG"
  } > "$STATE_DIR/release.current"
  rm -f -- "$PREV"
}

T0="$(date +%s)"
METHOD=""
if [ "$RESTORE_BACKUP" = "1" ]; then
  # --- Restore del backup dell'update -------------------------------------------------------------
  METHOD="restore del backup $PREV_BACKUP"
  STEP="restore del backup dell'update"
  [ -n "$PREV_BACKUP" ] || fail "release.previous non indica il backup dell'update."
  step "Fermo di$RESTART, switch a $PREV_TAG e restore di $PREV_BACKUP (lan-restore.sh --replace-live)"
  # shellcheck disable=SC2086
  [ -z "$RESTART" ] || compose stop $RESTART
  switch_release
  "$ROOT/scripts/lan-restore.sh" --state-dir "$STATE_DIR" "$PREV_BACKUP" --replace-live
elif [ "$CUR_REV" = "$PREV_REV" ]; then
  METHOD="solo codice e immagini (schema invariato: $CUR_REV)"
  STEP="switch a $PREV_TAG"
  step "Schema invariato ($CUR_REV): switch a $PREV_TAG"
  switch_release
else
  # --- alembic downgrade con l'immagine attuale ---------------------------------------------------
  METHOD="alembic downgrade $CUR_REV -> $PREV_REV"
  STEP="backup di sicurezza"
  step "Backup di sicurezza prima del downgrade"
  "$ROOT/scripts/lan-backup.sh" --state-dir "$STATE_DIR" --no-retention --no-copy
  STEP="alembic downgrade"
  step "Fermo di$RESTART e alembic downgrade $CUR_REV -> $PREV_REV (immagine $CUR_TAG)"
  # shellcheck disable=SC2086
  [ -z "$RESTART" ] || compose stop $RESTART
  if ! compose run --rm --no-deps -T migrate alembic downgrade "$PREV_REV"; then
    lb_err "downgrade fallito: lo schema resta alla revisione $CUR_REV (transazione annullata)."
    if [ -n "$RESTART" ]; then
      # shellcheck disable=SC2086
      compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" $RESTART || true
      lb_log "Versione $CUR_TAG di nuovo in esercizio. Alternativa: scripts/lan-rollback.sh --restore-backup"
    fi
    fail "alembic downgrade non riuscito."
  fi
  STEP="switch a $PREV_TAG"
  switch_release
fi

# --- Avvio e controlli ----------------------------------------------------------------------------
STEP="avvio di $PREV_TAG"
# shellcheck disable=SC2086
compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" db migrate $SERVICES
img="$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q backend)" 2>/dev/null || true)"
[ "$img" = "$PREFIX-backend:$PREV_TAG" ] || fail "il backend usa l'immagine '$img' invece di $PREFIX-backend:$PREV_TAG."
REV_NOW="$(db_revision)"
[ "$REV_NOW" = "$PREV_REV" ] || fail "revisione Alembic $REV_NOW invece di $PREV_REV."
compose exec -T backend python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=8).status == 200 else 1)" \
  || fail "/ready del backend non risponde 200."

STEP="fine"
lr_log_release "$STATE_DIR" rollback "$CUR_TAG" "$PREV_TAG" ok "$CUR_REV" "$REV_NOW" "$METHOD"
lb_log "ROLLBACK COMPLETATO: $CUR_TAG -> $PREV_TAG ($METHOD, $(( $(date +%s) - T0 )) s). Commit precedente del checkout: $CUR_COMMIT."
