#!/usr/bin/env bash
# Restore di un backup del rilascio in LAN (PR-10c, docs/release/lan-install.md §8).
#
# Uso:
#   scripts/lan-restore.sh [--state-dir DIR] [--from DIR] <BACKUP|latest> MODALITÀ
#
# BACKUP è il nome (backup-AAAAMMGGTHHMMSSZ) o il percorso di un backup dentro la cartella dei
# backup (LAN_BACKUP_DIR), la copia fuori sede (LAN_BACKUP_COPY_DIR) o la cartella --from;
# "latest" è il più recente. Percorsi fuori da queste cartelle sono rifiutati.
#
# Modalità (una sola, obbligatoria):
#   --check                Prova di restore: ripristina in un database temporaneo
#                          (restore_check_<data>) sullo stesso PostgreSQL, controlla revisione
#                          Alembic, tabelle e upload rispetto al MANIFEST, poi lo cancella.
#                          Non tocca il DB in uso né gli upload. È la prova mensile.
#   --target-db NOME       Ripristina in un NUOVO database NOME (che non deve esistere e non può
#                          essere quello in uso) e lo lascia lì per consultarlo.
#     [--uploads-dir DIR]  ...ed estrae gli upload in DIR (inesistente o vuota) sull'host.
#   --replace-live         Sostituisce il DB in uso e gli upload con il backup. Prima esegue
#                          sempre un backup di sicurezza dello stato attuale (lan-backup.sh
#                          --no-retention --no-copy); se il DB in uso non esiste più, salva
#                          almeno gli upload attuali. Ferma backend e web durante il restore e
#                          li riavvia alla fine (le migrazioni portano lo schema a head).
#
# Opzioni:
#   --state-dir DIR        Cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state)
#   --from DIR             Altra cartella di backup ammessa (es. disco montato con le copie);
#                          deve contenere il marcatore .lan-backups
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
FROM_DIR=""
BACKUP_ARG=""
MODE=""
TARGET_DB=""
UPLOADS_DIR=""

usage() { sed -n '2,33p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }
set_mode() { [ -z "$MODE" ] || fail "indica una sola modalità (--check, --target-db o --replace-live)."; MODE="$1"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) need_value "$1" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
    --from) need_value "$1" "${2:-}"; FROM_DIR="$2"; shift 2 ;;
    --check) set_mode check; shift ;;
    --target-db) need_value "$1" "${2:-}"; set_mode target; TARGET_DB="$2"; shift 2 ;;
    --uploads-dir) need_value "$1" "${2:-}"; UPLOADS_DIR="$2"; shift 2 ;;
    --replace-live) set_mode live; shift ;;
    -h|--help) usage; exit 0 ;;
    -*) usage >&2; fail "opzione sconosciuta: $1" ;;
    *) [ -z "$BACKUP_ARG" ] || fail "un solo backup per volta."; BACKUP_ARG="$1"; shift ;;
  esac
done

[ -n "$BACKUP_ARG" ] || { usage >&2; fail "indica il backup da ripristinare (nome, percorso o latest)."; }
[ -n "$MODE" ] || { usage >&2; fail "indica la modalità: --check, --target-db NOME o --replace-live. Per default il DB in uso non viene mai sovrascritto."; }
[ -z "$UPLOADS_DIR" ] || [ "$MODE" = "target" ] || fail "--uploads-dir vale solo con --target-db."

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || fail "$CONF non trovato: esegui prima scripts/lan-install.sh."
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
BACKUP_DIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"
BACKUP_DIR="${BACKUP_DIR:-$STATE_DIR/backups}"
COPY_DIR="$(lb_conf_get "$CONF" LAN_BACKUP_COPY_DIR)"

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }
db_sh() { compose exec -T db sh -c "$@"; }
db_running() { [ -n "$(compose ps --status running -q db 2>/dev/null)" ]; }
service_running() { [ -n "$(compose ps --status running -q "$1" 2>/dev/null)" ]; }
db_exists() {
  [ "$(db_sh "psql -U \"\$POSTGRES_USER\" -d postgres -Atc \"SELECT 1 FROM pg_database WHERE datname = '$1'\"" | tr -d '\r')" = "1" ]
}
db_revision() {
  db_sh 'psql -U "$POSTGRES_USER" -d "$1" -Atc "SELECT version_num FROM alembic_version"' sh "$1" | tr -d '\r' | head -n 1
}
restore_into() {
  db_sh 'createdb -U "$POSTGRES_USER" "$1"' sh "$1"
  db_sh 'pg_restore -U "$POSTGRES_USER" -d "$1" --no-owner --no-privileges --exit-on-error' sh "$1" < "$BACKUP/db.dump"
}
drop_db() { db_sh 'dropdb -U "$POSTGRES_USER" --force --if-exists "$1"' sh "$1"; }

# --- Backup scelto e verifica preliminare -------------------------------------------------------
BACKUP="$(lb_resolve_backup "$BACKUP_ARG" "$BACKUP_DIR" "$COPY_DIR" "$FROM_DIR")" || exit 1
lb_log "Backup: $BACKUP"
lb_verify_files "$BACKUP" || fail "il backup non supera la verifica: restore annullato."
M_REVISION="$(lb_conf_get "$BACKUP/MANIFEST" alembic_revision)"
M_FILES="$(lb_conf_get "$BACKUP/MANIFEST" uploads_files)"
lb_log "MANIFEST: progetto $(lb_conf_get "$BACKUP/MANIFEST" project), creato $(lb_conf_get "$BACKUP/MANIFEST" created_at_utc), revisione $M_REVISION, $M_FILES upload."

db_running || fail "il container db del progetto $PROJECT non è in esecuzione: avvialo con scripts/lan-compose.sh --state-dir $STATE_DIR up -d db"
LIVE_DB="$(db_sh 'printf "%s" "$POSTGRES_DB"')"
[ -n "$LIVE_DB" ] || fail "nome del database in uso non disponibile."

LOCK_DIR="$(dirname "$BACKUP")"
LOCKED=0
TEMP_DB=""
TEMP_DIR=""
cleanup() {
  local code=$?
  [ -z "$TEMP_DIR" ] || rm -rf -- "$TEMP_DIR"
  if [ -n "$TEMP_DB" ]; then drop_db "$TEMP_DB" >/dev/null 2>&1 || true; fi
  [ "$LOCKED" = "0" ] || lb_lock_release "$LOCK_DIR"
  exit "$code"
}
trap cleanup EXIT
take_lock() { lb_lock_acquire "$LOCK_DIR" || exit 1; LOCKED=1; }

check_revision() {
  local got
  got="$(db_revision "$1")"
  [ "$got" = "$M_REVISION" ] || fail "revisione Alembic ripristinata '$got' diversa dal MANIFEST '$M_REVISION'."
  lb_log "Revisione Alembic: $got (uguale al MANIFEST)."
}

print_counts() {
  local counts tables rows
  counts="$(db_sh "$(lb_db_counts_script)" sh "$1" | tr -d '\r')"
  tables="$(printf '%s\n' "$counts" | grep -c . || true)"
  rows="$(printf '%s\n' "$counts" | awk '{s += $2} END {print s + 0}')"
  [ "$tables" -gt 0 ] || fail "nessuna tabella nel database ripristinato."
  printf '%s\n' "$counts" | sed 's/^/    /'
  lb_log "Database $1: $tables tabelle, $rows righe."
}

check_uploads_archive() {
  local dir="$1" got
  tar -xzf "$BACKUP/uploads.tar.gz" -C "$dir"
  got="$(find "$dir" -type f | wc -l | tr -d ' ')"
  [ "$got" = "$M_FILES" ] || fail "upload estratti $got, attesi $M_FILES dal MANIFEST."
  lb_log "Upload: $got file estratti (uguali al MANIFEST)."
}

START_TS="$(date +%s)"
case "$MODE" in
  # --- Prova di restore (non distruttiva) ---------------------------------------------------------
  check)
    take_lock
    TEMP_DB="restore_check_$(date -u +%Y%m%d%H%M%S)"
    ! db_exists "$TEMP_DB" || fail "il database temporaneo $TEMP_DB esiste già."
    lb_log "Prova di restore nel database temporaneo $TEMP_DB (il DB in uso $LIVE_DB non viene toccato)."
    restore_into "$TEMP_DB"
    check_revision "$TEMP_DB"
    print_counts "$TEMP_DB"
    TEMP_DIR="$(mktemp -d)"
    check_uploads_archive "$TEMP_DIR"
    drop_db "$TEMP_DB"
    TEMP_DB=""
    ELAPSED=$(( $(date +%s) - START_TS ))
    echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) OK $(basename "$BACKUP") ${ELAPSED}s" > "$LOCK_DIR/LAST_RESTORE_CHECK" 2>/dev/null || true
    lb_log "PROVA DI RESTORE OK: $(basename "$BACKUP") in $ELAPSED s; database temporaneo cancellato."
    ;;

  # --- Restore in un nuovo database ---------------------------------------------------------------
  target)
    lb_valid_db_name "$TARGET_DB" || fail "nome di database non valido: '$TARGET_DB' (minuscole, cifre e _; non postgres/template)."
    [ "$TARGET_DB" != "$LIVE_DB" ] || fail "'$TARGET_DB' è il database in uso: per sostituirlo serve --replace-live."
    take_lock
    ! db_exists "$TARGET_DB" || fail "il database $TARGET_DB esiste già: scegli un altro nome (non viene sovrascritto)."
    if [ -n "$UPLOADS_DIR" ]; then
      if [ -e "$UPLOADS_DIR" ]; then
        [ -d "$UPLOADS_DIR" ] && [ -z "$(ls -A "$UPLOADS_DIR")" ] || fail "$UPLOADS_DIR esiste e non è una cartella vuota."
      fi
      mkdir -p "$UPLOADS_DIR"
    fi
    restore_into "$TARGET_DB"
    check_revision "$TARGET_DB"
    print_counts "$TARGET_DB"
    if [ -n "$UPLOADS_DIR" ]; then check_uploads_archive "$UPLOADS_DIR"; fi
    lb_log "Restore completato nel database $TARGET_DB ($(( $(date +%s) - START_TS )) s). Il DB in uso non è stato toccato."
    lb_log "Per cancellarlo: scripts/lan-compose.sh --state-dir $STATE_DIR exec db dropdb -U <utente> $TARGET_DB"
    ;;

  # --- Sostituzione del DB in uso -----------------------------------------------------------------
  live)
    lb_log "ATTENZIONE: il database $LIVE_DB e gli upload del progetto $PROJECT saranno sostituiti con $(basename "$BACKUP")."
    SAFETY=""
    if db_exists "$LIVE_DB"; then
      lb_log "Backup di sicurezza dello stato attuale (lan-backup.sh --no-retention --no-copy)..."
      "$ROOT/scripts/lan-backup.sh" --state-dir "$STATE_DIR" --no-retention --no-copy \
        || fail "backup di sicurezza non riuscito: restore annullato, nulla è stato modificato."
      SAFETY="$(cat "$(lb_abs_dir "$BACKUP_DIR")/LAST_SUCCESS")"
      lb_log "Backup di sicurezza: $SAFETY"
    else
      lb_prepare_dir "$BACKUP_DIR"
      SAFETY="safety-uploads-$(date -u +%Y%m%dT%H%M%SZ).tar.gz"
      lb_log "Il database $LIVE_DB non esiste: nessun dump di sicurezza possibile. Salvo gli upload attuali in $BACKUP_DIR/$SAFETY"
      (umask 077 && compose run --rm --no-deps -T --entrypoint tar backend -C /data/uploads -czf - . > "$BACKUP_DIR/$SAFETY")
    fi
    take_lock
    RESTART=""
    for s in backend web; do
      if service_running "$s"; then RESTART="$RESTART $s"; fi
    done
    lb_log "Fermo backend e web${RESTART:+ (riavviati alla fine:$RESTART)}."
    compose stop backend web
    trap 'code=$?; if [ $code -ne 0 ]; then lb_err "restore interrotto: il DB $LIVE_DB o gli upload possono essere incompleti. Stato precedente salvato in: $SAFETY (scripts/lan-restore.sh $SAFETY --replace-live)."; fi; [ "$LOCKED" = "0" ] || lb_lock_release "$LOCK_DIR"; exit $code' EXIT
    T0="$(date +%s)"
    # Da qui il DB in uso è incompleto finché il marcatore resta. Se lo era già, i dati di prima sono
    # quelli salvati allora, non lo stato attuale.
    MARK="$STATE_DIR/$LB_RESTORE_MARK"
    if lb_restore_incomplete "$STATE_DIR"; then
      SAFETY="$(lb_conf_get "$MARK" safety)"
    else
      LIVE_OID="$(lb_live_oid)"
      printf 'safety=%s\noid_before=%s\n' "$SAFETY" "$LIVE_OID" > "$MARK"
    fi
    drop_db "$LIVE_DB" || { lb_restore_incomplete "$STATE_DIR" || rm -f -- "$MARK"; fail "cancellazione del database $LIVE_DB non riuscita."; }
    restore_into "$LIVE_DB"
    check_revision "$LIVE_DB"
    print_counts "$LIVE_DB"
    lb_log "Database ripristinato in $(( $(date +%s) - T0 )) s."
    T0="$(date +%s)"
    compose run --rm --no-deps -T --entrypoint sh backend -c 'find /data/uploads -mindepth 1 -delete && tar -xzf - -C /data/uploads && find /data/uploads -type f | wc -l' \
      < "$BACKUP/uploads.tar.gz" > "$STATE_DIR/.restore-upload-count"
    GOT="$(tr -dc '0-9' < "$STATE_DIR/.restore-upload-count")"
    rm -f -- "$STATE_DIR/.restore-upload-count"
    [ "$GOT" = "$M_FILES" ] || fail "upload ripristinati $GOT, attesi $M_FILES."
    lb_log "Upload ripristinati: $GOT file in $(( $(date +%s) - T0 )) s."
    rm -f -- "$MARK"
    if [ -n "$RESTART" ]; then
      # shellcheck disable=SC2086
      compose up -d --wait --wait-timeout 300 $RESTART
      lb_log "Riavviati:$RESTART."
    else
      lb_log "Backend e web erano fermi: avviali con scripts/lan-compose.sh --state-dir $STATE_DIR up -d"
    fi
    lb_log "RESTORE COMPLETATO in $(( $(date +%s) - START_TS )) s. Stato precedente: $SAFETY"
    ;;
esac
