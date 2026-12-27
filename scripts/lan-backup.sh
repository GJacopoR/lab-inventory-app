#!/usr/bin/env bash
# Backup del rilascio in LAN: database + upload (PR-10c, docs/release/lan-install.md §8).
#
# Uso:
#   scripts/lan-backup.sh [--state-dir DIR] [opzioni]          crea un backup
#   scripts/lan-backup.sh [--state-dir DIR] --list             elenca i backup
#   scripts/lan-backup.sh [--state-dir DIR] --verify [NOME]    verifica un backup (default: latest)
#
# Opzioni (ognuna prevale sulla chiave di lan.conf indicata):
#   --state-dir DIR      Cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state)
#   --backup-dir DIR     Cartella dei backup            LAN_BACKUP_DIR (default: <stato>/backups)
#   --copy-dir DIR       Copia fuori sede, già montata  LAN_BACKUP_COPY_DIR (default: nessuna)
#   --keep-daily N       Giornalieri da tenere          LAN_BACKUP_KEEP_DAILY (default: 14)
#   --keep-weekly N      Settimanali da tenere          LAN_BACKUP_KEEP_WEEKLY (default: 8)
#   --no-retention       Non applica la retention (usato dal backup di sicurezza del restore)
#   --no-copy            Non esegue la copia fuori sede
#
# Ordine: pg_dump (formato custom) PRIMA, poi archivio degli upload. Ogni documento presente nel
# dump ha quindi il suo file nell'archivio; un file caricato tra i due passi resta solo come file
# in più, senza riga nel DB. Il backup si scrive in .tmp-backup-... e diventa backup-... con un
# rename solo dopo la verifica (pg_restore --list, checksum, dimensioni). Un lock impedisce due
# esecuzioni insieme. Esito non zero se qualcosa fallisce; in quel caso BACKUP_FAILED nella
# cartella dei backup descrive l'errore e i backup precedenti restano intatti.
#
# I backup contengono dati personali e gli hash delle password degli utenti, non cifrati:
# la cartella è 700, i file 600; la copia fuori sede va protetta allo stesso modo.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
OPT_BACKUP_DIR=""
OPT_COPY_DIR=""
OPT_KEEP_DAILY=""
OPT_KEEP_WEEKLY=""
RETENTION=1
COPY=1
ACTION="create"
VERIFY_ARG="latest"

usage() { sed -n '2,28p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }

while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) need_value "$1" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
    --backup-dir) need_value "$1" "${2:-}"; OPT_BACKUP_DIR="$2"; shift 2 ;;
    --copy-dir) need_value "$1" "${2:-}"; OPT_COPY_DIR="$2"; shift 2 ;;
    --keep-daily) need_value "$1" "${2:-}"; OPT_KEEP_DAILY="$2"; shift 2 ;;
    --keep-weekly) need_value "$1" "${2:-}"; OPT_KEEP_WEEKLY="$2"; shift 2 ;;
    --no-retention) RETENTION=0; shift ;;
    --no-copy) COPY=0; shift ;;
    --list) ACTION="list"; shift ;;
    --verify)
      ACTION="verify"
      if [ -n "${2:-}" ] && [ "${2#--}" = "$2" ]; then VERIFY_ARG="$2"; shift; fi
      shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "opzione sconosciuta: $1" ;;
  esac
done

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || fail "$CONF non trovato: esegui prima scripts/lan-install.sh."
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"

PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
BACKUP_DIR="${OPT_BACKUP_DIR:-$(lb_conf_get "$CONF" LAN_BACKUP_DIR)}"
BACKUP_DIR="${BACKUP_DIR:-$STATE_DIR/backups}"
COPY_DIR="${OPT_COPY_DIR:-$(lb_conf_get "$CONF" LAN_BACKUP_COPY_DIR)}"
KEEP_DAILY="${OPT_KEEP_DAILY:-$(lb_conf_get "$CONF" LAN_BACKUP_KEEP_DAILY)}"
KEEP_DAILY="${KEEP_DAILY:-14}"
KEEP_WEEKLY="${OPT_KEEP_WEEKLY:-$(lb_conf_get "$CONF" LAN_BACKUP_KEEP_WEEKLY)}"
KEEP_WEEKLY="${KEEP_WEEKLY:-8}"
lb_is_uint "$KEEP_DAILY" && [ "$KEEP_DAILY" -ge 1 ] || fail "LAN_BACKUP_KEEP_DAILY non valido: '$KEEP_DAILY' (intero >= 1)."
lb_is_uint "$KEEP_WEEKLY" || fail "LAN_BACKUP_KEEP_WEEKLY non valido: '$KEEP_WEEKLY' (intero >= 0)."

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }

# Comandi eseguiti nel container db con le variabili dell'immagine postgres (utente e nome del
# DB); la connessione è sul socket locale del container, senza password.
db_sh() { compose exec -T db sh -c "$@"; }
db_running() { [ -n "$(compose ps --status running -q db 2>/dev/null)" ]; }

# --- Elenco e verifica --------------------------------------------------------------------------
list_backups() {
  local d n
  for d in "$BACKUP_DIR" "$COPY_DIR"; do
    [ -n "$d" ] || continue
    echo "Backup in $d:"
    if [ ! -f "$d/$LB_MARKER" ]; then echo "  (cartella non preparata o non montata)"; continue; fi
    for n in $(lb_list_valid "$d"); do
      printf '  %s  revisione=%s  dump=%s byte  upload=%s file\n' "$n" \
        "$(lb_conf_get "$d/$n/MANIFEST" alembic_revision)" \
        "$(lb_conf_get "$d/$n/MANIFEST" db_dump_bytes)" \
        "$(lb_conf_get "$d/$n/MANIFEST" uploads_files)"
    done
    [ ! -f "$d/BACKUP_FAILED" ] || echo "  ATTENZIONE: ultimo backup fallito, vedi $d/BACKUP_FAILED"
  done
}

# Verifica completa: file e checksum (sull'host), poi pg_restore --list nel container db.
verify_backup() {
  local dir="$1" entries
  lb_verify_files "$dir" || return 1
  if db_running; then
    entries="$(compose exec -T db pg_restore --list < "$dir/db.dump" | grep -c 'TABLE DATA' || true)"
    [ "${entries:-0}" -gt 0 ] || { lb_err "$dir: pg_restore --list non trova dati nel dump."; return 1; }
    lb_log "Verificato $(basename "$dir"): checksum, archivio degli upload, pg_restore --list ($entries tabelle con dati)."
  else
    lb_log "Verificato $(basename "$dir"): checksum e archivio degli upload (pg_restore --list saltato: container db fermo)."
  fi
}

if [ "$ACTION" = "list" ]; then
  list_backups
  exit 0
fi
if [ "$ACTION" = "verify" ]; then
  target="$(lb_resolve_backup "$VERIFY_ARG" "$BACKUP_DIR" "$COPY_DIR")" || exit 1
  verify_backup "$target"
  exit $?
fi

# --- Creazione ----------------------------------------------------------------------------------
lb_prepare_dir "$BACKUP_DIR" || exit 1
BACKUP_DIR="$(lb_abs_dir "$BACKUP_DIR")"
lb_lock_acquire "$BACKUP_DIR" || exit 1

TMP=""
STEP="avvio"
on_exit() {
  local code=$?
  if [ "$code" -ne 0 ]; then
    [ -z "$TMP" ] || [ ! -d "$TMP" ] || rm -rf -- "$TMP"
    {
      echo "Backup FALLITO il $(date '+%Y-%m-%d %H:%M:%S %z') (progetto $PROJECT)."
      echo "Passo: $STEP (codice di uscita $code)."
      if [ -n "${NAME:-}" ] && [ -d "$BACKUP_DIR/$NAME" ]; then
        echo "Il backup locale $NAME è completo e verificato: è fallito un passo successivo (retention o copia fuori sede)."
      fi
      if [ "$(lb_os)" = Darwin ]; then DETAILS="./inventory backup-schedule status"; else DETAILS="journalctl -u $PROJECT-backup.service"; fi
      echo "I backup precedenti non sono stati toccati. Dettagli: $DETAILS"
      echo "oppure rilancia a mano: scripts/lan-backup.sh --state-dir $STATE_DIR"
    } > "$BACKUP_DIR/BACKUP_FAILED" 2>/dev/null || true
    lb_err "backup fallito al passo '$STEP'."
  fi
  lb_lock_release "$BACKUP_DIR"
  exit "$code"
}
trap on_exit EXIT

lb_clean_stale_tmp "$BACKUP_DIR"

STEP="controllo del container db"
db_running || fail "il container db del progetto $PROJECT non è in esecuzione (scripts/lan-compose.sh --state-dir $STATE_DIR ps)."

# Un backup parziale sembrerebbe buono e, con la retention, cancellerebbe quello con i dati di prima.
if lb_restore_incomplete "$STATE_DIR"; then
  STEP="controllo del database in uso (incompleto per un restore interrotto)"
  SAFETY="$(lb_conf_get "$STATE_DIR/$LB_RESTORE_MARK" safety)"
  lb_is_backup_name "$SAFETY" || SAFETY=latest
  lb_err "il database in uso è incompleto: un restore si è interrotto a metà, un backup adesso sarebbe parziale. $(lb_restore_note "$STATE_DIR") Per ripartire cancella il database incompleto e rifai il restore:"
  printf '    %s\n' "$(lb_drop_live_cmd "$ROOT" "$STATE_DIR")" \
    "$(printf '%q/scripts/lan-restore.sh --state-dir %q' "$ROOT" "$STATE_DIR") $SAFETY --replace-live" >&2
  exit 1
fi

NAME="backup-$(date -u +%Y%m%dT%H%M%SZ)"
while [ -e "$BACKUP_DIR/$NAME" ]; do
  sleep 1
  NAME="backup-$(date -u +%Y%m%dT%H%M%SZ)"
done
TMP="$BACKUP_DIR/.tmp-$NAME"
(umask 077 && mkdir "$TMP")
umask 077
START_TS="$(date +%s)"
lb_log "Backup $NAME del progetto $PROJECT in $BACKUP_DIR"

STEP="lettura del nome del database"
DB_NAME="$(db_sh 'printf "%s" "$POSTGRES_DB"')"
[ -n "$DB_NAME" ] || fail "nome del database non disponibile nel container db."

STEP="pg_dump"
db_sh 'pg_dump -Fc -U "$POSTGRES_USER" -d "$POSTGRES_DB"' > "$TMP/db.dump"
REVISION="$(db_sh 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT version_num FROM alembic_version"' | tr -d '\r' | head -n 1)"
lb_log "Database $DB_NAME: dump di $(lb_size "$TMP/db.dump") byte, revisione Alembic ${REVISION:-assente}."

STEP="archivio degli upload"
if [ -n "$(compose ps --status running -q backend 2>/dev/null)" ]; then
  compose exec -T backend tar -C /data/uploads -czf - . > "$TMP/uploads.tar.gz"
else
  compose run --rm --no-deps -T --entrypoint tar backend -C /data/uploads -czf - . > "$TMP/uploads.tar.gz"
fi
UPLOAD_FILES="$(lb_tar_file_count "$TMP/uploads.tar.gz")"
lb_log "Upload: $UPLOAD_FILES file, archivio di $(lb_size "$TMP/uploads.tar.gz") byte."

STEP="verifica del dump (pg_restore --list)"
TABLE_DATA="$(compose exec -T db pg_restore --list < "$TMP/db.dump" | grep -c 'TABLE DATA' || true)"
[ "${TABLE_DATA:-0}" -gt 0 ] || fail "pg_restore --list non trova dati nel dump."

STEP="manifest e checksum"
{
  echo "format=1"
  echo "created_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  echo "project=$PROJECT"
  echo "database=$DB_NAME"
  echo "alembic_revision=$REVISION"
  echo "db_dump=db.dump"
  echo "db_dump_format=custom"
  echo "db_dump_bytes=$(lb_size "$TMP/db.dump")"
  echo "db_dump_sha256=$(lb_sha256 "$TMP/db.dump")"
  echo "db_table_data_entries=$TABLE_DATA"
  echo "uploads_archive=uploads.tar.gz"
  echo "uploads_bytes=$(lb_size "$TMP/uploads.tar.gz")"
  echo "uploads_sha256=$(lb_sha256 "$TMP/uploads.tar.gz")"
  echo "uploads_files=$UPLOAD_FILES"
  echo "order=db_then_uploads"
  echo "tool=scripts/lan-backup.sh"
} > "$TMP/MANIFEST"
lb_write_sums "$TMP"

STEP="verifica dei file"
lb_verify_files "$TMP"
chmod 600 "$TMP"/*
chmod 700 "$TMP"

STEP="rename atomico"
mv -- "$TMP" "$BACKUP_DIR/$NAME"
TMP=""
ELAPSED=$(( $(date +%s) - START_TS ))
lb_log "Backup completato: $BACKUP_DIR/$NAME ($(du -sk "$BACKUP_DIR/$NAME" | awk '{print $1}') KiB, $ELAPSED s)."

# Backup dell'ultimo update: la retention non lo cancella finché un nuovo update non riscrive
# release.previous o un rollback riuscito non lo rimuove.
UPDATE_BACKUP="$(lb_conf_get "$STATE_DIR/release.previous" backup)"
if [ "$RETENTION" = "1" ]; then
  STEP="retention"
  lb_apply_retention "$BACKUP_DIR" "$KEEP_DAILY" "$KEEP_WEEKLY" "$UPDATE_BACKUP"
fi

if [ "$COPY" = "1" ] && [ -n "$COPY_DIR" ]; then
  STEP="copia fuori sede in $COPY_DIR"
  lb_require_marker "$COPY_DIR"
  COPY_DIR="$(lb_abs_dir "$COPY_DIR")"
  [ "$COPY_DIR" != "$BACKUP_DIR" ] || fail "LAN_BACKUP_COPY_DIR coincide con la cartella dei backup."
  lb_clean_stale_tmp "$COPY_DIR"
  cp -Rp -- "$BACKUP_DIR/$NAME" "$COPY_DIR/.tmp-$NAME"
  lb_verify_files "$COPY_DIR/.tmp-$NAME"
  mv -- "$COPY_DIR/.tmp-$NAME" "$COPY_DIR/$NAME"
  lb_log "Copia fuori sede verificata: $COPY_DIR/$NAME"
  if [ "$RETENTION" = "1" ]; then
    lb_apply_retention "$COPY_DIR" "$KEEP_DAILY" "$KEEP_WEEKLY" "$UPDATE_BACKUP"
  fi
  rm -f -- "$COPY_DIR/BACKUP_FAILED"
elif [ -z "$COPY_DIR" ]; then
  lb_log "Copia fuori sede non configurata (LAN_BACKUP_COPY_DIR vuota): il backup resta solo su questo server."
fi

STEP="fine"
rm -f -- "$BACKUP_DIR/BACKUP_FAILED"
echo "$NAME" > "$BACKUP_DIR/LAST_SUCCESS"
lb_log "OK: $NAME"
