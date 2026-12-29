#!/usr/bin/env bash
# Rollback dell'ultimo update del rilascio in LAN (PR-10d, docs/release/lan-install.md §9).
#
# Uso:
#   scripts/lan-rollback.sh [--state-dir DIR] [--restore-backup] [--wait-timeout S]
#
# Torna alla versione registrata in release.previous dall'ultimo update (un passo solo: a
# rollback riuscito release.previous viene rimosso). Prima di cambiare qualcosa esegue un backup di
# sicurezza dello stato attuale. Se si interrompe, release.previous resta e il comando si rilancia.
#
# Schema del database:
#   - revisione Alembic uguale a quella della versione precedente: cambiano solo codice e
#     immagini, i dati restano tutti;
#   - revisione diversa (l'update ha applicato migrazioni), default: "alembic downgrade" alla
#     revisione precedente con l'immagine ATTUALE (che contiene le migrazioni da annullare). I dati
#     scritti dopo l'update restano, tranne quelli nelle colonne o tabelle che il downgrade
#     elimina. Se il downgrade fallisce lo schema resta com'era e riparte la versione attuale;
#   - --restore-backup: invece del downgrade ripristina il backup preso dall'update
#     (scripts/lan-restore.sh --replace-live). Si perdono i dati scritti dopo l'update. Il backup
#     viene verificato PRIMA di fermare i servizi: se manca o non è valido non cambia nulla. Tag,
#     checkout e release.previous cambiano solo a restore riuscito; se il restore fallisce prima di
#     toccare il database riparte la versione attuale, altrimenti lo script stampa i comandi. Un
#     database lasciato a metà da un restore viene riconosciuto e rifiutato finché non è rifatto.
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

usage() { sed -n '2,31p' "$HERE/lan-rollback.sh" | sed 's/^# \{0,1\}//'; }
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
BACKUP_DIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"
BACKUP_DIR="${BACKUP_DIR:-$STATE_DIR/backups}"
COPY_DIR="$(lb_conf_get "$CONF" LAN_BACKUP_COPY_DIR)"
lr_valid_tag "$PREV_TAG" || fail "tag non valido in release.previous: '$PREV_TAG'."
case "$PREV_COMMIT" in ''|*[!0-9a-f]*) fail "commit non valido in release.previous." ;; esac

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }
db_sh() { compose exec -T db sh -c "$@"; }
running() { [ -n "$(compose ps --status running -q "$1" 2>/dev/null)" ]; }
has_container() { [ -n "$(compose ps -a -q "$1" 2>/dev/null)" ]; }
db_revision() { db_sh 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT version_num FROM alembic_version"' | tr -d '\r' | head -n 1; }

# Comandi da copiare così come sono, stampati quando serve l'intervento di una persona.
SD="--state-dir $(printf '%q' "$STATE_DIR")"
CMD_ROLLBACK="$(printf '%q' "$ROOT")/scripts/lan-rollback.sh $SD"
CMD_BACKUP="$(printf '%q' "$ROOT")/scripts/lan-backup.sh $SD"
CMD_RESTORE="$(printf '%q' "$ROOT")/scripts/lan-restore.sh $SD"
CMD_COMPOSE="$(printf '%q' "$ROOT")/scripts/lan-compose.sh $SD"
CMD_DROP_DB="$(lb_drop_live_cmd "$ROOT" "$STATE_DIR")"
show_cmd() { printf '    %s\n' "$@" >&2; }

# Stampa il percorso del backup dell'update se c'è, è integro e ha la revisione Alembic della
# versione precedente: prima nella cartella dei backup, poi nella copia fuori sede (audit D59).
update_backup() {
  local d path rev
  [ -n "$PREV_BACKUP" ] || { lb_err "release.previous non indica il backup dell'update."; return 1; }
  for d in "$BACKUP_DIR" "$COPY_DIR"; do
    [ -n "$d" ] || continue
    path="$(lb_resolve_backup "$PREV_BACKUP" "$d")" && lb_verify_files "$path" || continue
    rev="$(lb_conf_get "$path/MANIFEST" alembic_revision)"
    if [ "$rev" = "$PREV_REV" ]; then echo "$path"; return 0; fi
    lb_err "$path ha la revisione Alembic '$rev' invece di '$PREV_REV' ($PREV_TAG)."
  done
  return 1
}

step "Rollback del progetto $PROJECT: $CUR_TAG -> $PREV_TAG"
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "$ROOT non è un repository git."
lr_git_clean "$ROOT" || fail "il repository $ROOT ha modifiche ai file tracciati: annullale o salvale prima."
git -C "$ROOT" cat-file -e "$PREV_COMMIT^{commit}" 2>/dev/null || fail "il commit $PREV_COMMIT della versione precedente non è nel repository."
CUR_COMMIT="$(git -C "$ROOT" rev-parse HEAD)"

lb_lock_acquire "$STATE_DIR" || exit 1
STEP="avvio"
SWITCHED=0
BUILD_DIR="$STATE_DIR/.build-$PREV_TAG"
on_exit() {
  local code=$?
  rm -rf -- "$BUILD_DIR"
  lb_lock_release "$STATE_DIR"
  if [ "$code" -ne 0 ]; then
    lr_log_release "$STATE_DIR" rollback "$CUR_TAG" "$PREV_TAG" "fallito: $STEP"
    lb_err "rollback a $PREV_TAG non riuscito al passo '$STEP'."
    if [ "$SWITCHED" = "1" ]; then
      lb_err "il database è già alla revisione di $PREV_TAG. Corretta la causa (./inventory logs backend), completa il rollback senza --restore-backup:"
      show_cmd "$CMD_ROLLBACK"
      lb_err "se risponde 'nessun update da annullare' il cambio di versione è già completo: basta ./inventory start."
    fi
  fi
  lr_cleanup_reexec
  exit "$code"
}
trap on_exit EXIT

running db || fail "il container db del progetto $PROJECT non è in esecuzione."
SERVICES="backend"
if has_container web; then SERVICES="backend web"; fi

# --- Controlli prima di fermare o cambiare qualcosa -----------------------------------------------
if [ "$RESTORE_BACKUP" = "1" ]; then
  STEP="controllo del backup dell'update"
  if ! RESTORE_FROM="$(update_backup)"; then
    lb_err "il backup dell'update non è utilizzabile: nulla è stato fermato né modificato. Per tornare a $PREV_TAG senza il backup (alembic downgrade, i dati scritti dopo l'update restano):"
    show_cmd "$CMD_ROLLBACK"
    exit 1
  fi
  lb_log "Backup dell'update verificato: $RESTORE_FROM (revisione $PREV_REV)."
fi
STEP="lettura del database in uso"
DB_OID="$(lb_live_oid)" || fail "PostgreSQL non risponde: nulla è stato fermato né modificato."
CUR_REV=""
NOTE=""
# Un database rimasto a metà può avere già la revisione della versione precedente: conta il marcatore.
if lb_restore_incomplete "$STATE_DIR"; then
  NOTE="$(lb_restore_note "$STATE_DIR")"
elif [ -n "$DB_OID" ]; then
  CUR_REV="$(db_revision)" || CUR_REV=""
fi
if [ -z "$CUR_REV" ] && [ "$RESTORE_BACKUP" != "1" ]; then
  fail "il database in uso manca o è incompleto (un restore interrotto?): il downgrade non è possibile, usa $CMD_ROLLBACK --restore-backup${NOTE:+ ($NOTE)}"
elif [ -z "$CUR_REV" ] && [ -n "$DB_OID" ]; then
  # Il backup di sicurezza di lan-restore.sh sarebbe parziale: lan-backup.sh si rifiuta di farlo.
  lb_err "il database in uso è incompleto (un restore interrotto?). ${NOTE:+$NOTE }Controlla che ci sia il backup di sicurezza con i dati (primo comando), poi cancella il database incompleto e rilancia:"
  show_cmd "$CMD_BACKUP --list" "$CMD_DROP_DB" "$CMD_ROLLBACK --restore-backup"
  exit 1
fi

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

RESTART=""
for s in $SERVICES; do if running "$s"; then RESTART="$RESTART $s"; fi; done

switch_release() {
  SWITCHED=1
  lr_conf_set "$CONF" LAN_IMAGE_TAG "$PREV_TAG"
  git -C "$ROOT" checkout --quiet --detach "$PREV_COMMIT"
  {
    echo "tag=$PREV_TAG"
    echo "commit=$PREV_COMMIT"
    echo "revision=$PREV_REV"
    echo "installed_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
    echo "note=rollback da $CUR_TAG"
  } > "$STATE_DIR/release.current"
}

# Restore fallito dopo il fermo: tag, checkout e release.previous sono ancora quelli attuali.
# Finché il database è lo stesso di prima (OID) lan-restore.sh non ha toccato né dati né upload.
restore_failed() {
  local oid safety
  if ! oid="$(lb_live_oid)"; then
    lb_err "PostgreSQL non risponde: non so se il database è stato toccato. I servizi sono fermi, $CUR_TAG e release.previous non sono cambiati. Riavvia il database e rilancia, i controlli si ripetono:"
    show_cmd "$CMD_COMPOSE up -d --wait db" "$CMD_ROLLBACK --restore-backup"
    exit 1
  fi
  if [ -n "$DB_OID" ] && [ "$oid" = "$DB_OID" ]; then
    lb_err "restore non riuscito prima di toccare il database: dati e versione sono quelli di prima."
    # shellcheck disable=SC2086
    if [ -n "$RESTART" ] && compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" $RESTART; then
      lb_log "Versione $CUR_TAG di nuovo in esercizio. Corretta la causa, rilancia: $CMD_ROLLBACK --restore-backup"
    else
      lb_err "i servizi sono fermi. Per avviare di nuovo $CUR_TAG:"
      show_cmd "$CMD_COMPOSE up -d --wait db migrate $SERVICES"
    fi
    exit 1
  fi
  safety="$(lb_conf_get "$STATE_DIR/$LB_RESTORE_MARK" safety)"
  lb_is_backup_name "$safety" || safety=""
  STEP="$STEP${safety:+ (dati di prima in $safety)}"
  lb_err "il database in uso è stato cancellato o ripristinato solo in parte. I servizi restano fermi: non avviarli (./inventory start) prima di aver finito con una delle strade qui sotto. $CUR_TAG e release.previous non sono cambiati."
  if [ -n "$oid" ]; then
    lb_err "in ogni caso, prima cancella il database incompleto:"
    show_cmd "$CMD_DROP_DB"
  fi
  lb_err "1) corretta la causa (per esempio il disco pieno), riprova il rollback a $PREV_TAG:"
  show_cmd "$CMD_ROLLBACK --restore-backup"
  if [ -n "$safety" ]; then
    lb_err "2) oppure resta a $CUR_TAG con i dati di prima, salvati in $safety:"
    show_cmd "$CMD_RESTORE $safety --replace-live" "$CMD_COMPOSE up -d --wait db migrate $SERVICES"
  fi
  exit 1
}

T0="$(date +%s)"
METHOD=""
if [ "$RESTORE_BACKUP" = "1" ]; then
  # --- Restore del backup dell'update -------------------------------------------------------------
  METHOD="restore del backup $PREV_BACKUP"
  STEP="restore del backup dell'update"
  step "Fermo di $SERVICES, restore di $PREV_BACKUP (lan-restore.sh --replace-live) e switch a $PREV_TAG"
  # Fermi tutti, anche se non risultano attivi: un backend che continua a riavviarsi a tratti non lo
  # sembra. Con i servizi fermi lan-restore.sh non li riavvia: ripartono dopo lo switch.
  # shellcheck disable=SC2086
  compose stop $SERVICES \
    && "$ROOT/scripts/lan-restore.sh" --state-dir "$STATE_DIR" "$RESTORE_FROM" --replace-live \
    || restore_failed
  STEP="switch a $PREV_TAG"
  switch_release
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
  step "Fermo di $SERVICES e alembic downgrade $CUR_REV -> $PREV_REV (immagine $CUR_TAG)"
  # shellcheck disable=SC2086
  compose stop $SERVICES
  if ! compose run --rm --no-deps -T migrate alembic downgrade "$PREV_REV"; then
    lb_err "downgrade fallito: lo schema resta alla revisione $CUR_REV (transazione annullata)."
    if [ -n "$RESTART" ]; then
      # shellcheck disable=SC2086
      compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" $RESTART || true
      lb_log "Versione $CUR_TAG di nuovo in esercizio. Alternativa: scripts/lan-rollback.sh --restore-backup"
    else
      lb_err "i servizi sono fermi. Per avviare di nuovo $CUR_TAG (alternativa: scripts/lan-rollback.sh --restore-backup):"
      show_cmd "$CMD_COMPOSE up -d --wait db migrate $SERVICES"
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
rm -f -- "$PREV"
lr_log_release "$STATE_DIR" rollback "$CUR_TAG" "$PREV_TAG" ok "$CUR_REV" "$REV_NOW" "$METHOD"
lb_log "ROLLBACK COMPLETATO: $CUR_TAG -> $PREV_TAG ($METHOD, $(( $(date +%s) - T0 )) s). Commit precedente del checkout: $CUR_COMMIT."
