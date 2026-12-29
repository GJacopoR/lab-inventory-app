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
#                          La numerazione dei codici lotto non torna indietro: le etichette nuove
#                          non ripetono codici stampati dopo il backup (lan-install.md §8.6).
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

usage() { sed -n '2,30p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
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
db_sql() { db_sh 'psql -U "$POSTGRES_USER" -d "$1" -qAtc "$2"' sh "$1" "$2" | tr -d '\r'; }

# --- Numerazione dei codici lotto (D61) -----------------------------------------------------------
# I codici delle preparazioni (<prefisso>AAAAMMGG-NN) vengono dal contatore giornaliero
# lot_code_counters. Con un backup più vecchio il contatore torna indietro e le etichette nuove
# ripetono codici già stampati dopo il backup: due prodotti diversi con lo stesso lotto. Perciò si
# leggono i contatori del DB in uso prima di cancellarlo e, dopo il restore, nessun giorno resta
# sotto quei valori. Se il DB in uso non c'è, non si legge, è di un'altra installazione (server
# perso e appena reinstallato), è più vecchio del backup (server di riserva ripristinato tempo fa) o è
# quello lasciato a metà da un restore interrotto, gli ultimi numeri non si possono sapere: si lascia
# un margine.
LOT_CODE_MARGIN=50
# Giorni prima del backup compresi nel margine: una preparazione si può registrare anche dopo, con
# la vera data di produzione (al massimo un anno prima), più un giorno per il fuso orario.
LOT_CODE_PAST_DAYS=367
SQL_HAS_COUNTERS="SELECT to_regclass('public.lot_code_counters') IS NOT NULL"
SQL_COUNTERS="SELECT day, last_value FROM lot_code_counters ORDER BY day"
# Il primo utente creato identifica l'installazione: gli utenti non si cancellano.
SQL_INSTALLATION="SELECT id, extract(epoch FROM created_at) FROM users ORDER BY id LIMIT 1"
LIVE_INSTALLATION=""
LIVE_COUNTERS=""
# Presente dalla cancellazione del DB in uso all'aggiornamento dei contatori: se c'è già, un
# restore precedente si è interrotto e i contatori del DB in uso non sono quelli veri.
COUNTERS_PENDING="$STATE_DIR/.restore-lot-codes"

# Prima di cancellare il DB in uso. In caso di errore LIVE_INSTALLATION resta vuota (margine).
read_lot_counters() {
  local installation counters
  [ ! -e "$COUNTERS_PENDING" ] || return 1
  [ "$(db_sql "$LIVE_DB" "$SQL_HAS_COUNTERS")" = "t" ] || return 1
  installation="$(db_sql "$LIVE_DB" "$SQL_INSTALLATION")" || return 1
  counters="$(db_sql "$LIVE_DB" "$SQL_COUNTERS")" || return 1
  LIVE_INSTALLATION="$installation"
  LIVE_COUNTERS="$counters"
}

# 0 se i contatori del DB in uso ($1) hanno tutti i giorni di quelli del backup ($2), con valori almeno
# uguali. I contatori non diminuiscono mai: altrimenti il DB in uso era più vecchio del backup.
counters_cover() {
  printf '%s\n' "$1" '#' "$2" | awk -F'|' '
    $0 == "#" { backup = 1; next }
    NF != 2 { next }
    !backup { live[$1] = $2 + 0; next }
    !($1 in live) || live[$1] < $2 + 0 { older = 1 }
    END { exit older + 0 }'
}

# Dopo il restore. Restituisce 1 se la numerazione non è stata riportata avanti.
raise_lot_counters() {
  local has installation restored day values="" sql
  has="$(db_sql "$LIVE_DB" "$SQL_HAS_COUNTERS")" || return 1
  if [ "$has" != "t" ]; then
    lb_log "Codici lotto: il backup è di una versione senza numerazione automatica."
    [ -z "$LIVE_COUNTERS" ] || lb_log "ATTENZIONE: la numerazione riparte da 01 e può ripetere codici già stampati dopo il backup."
    return 0
  fi
  installation="$(db_sql "$LIVE_DB" "$SQL_INSTALLATION")" || return 1
  restored="$(db_sql "$LIVE_DB" "$SQL_COUNTERS")" || return 1
  if [ -n "$LIVE_INSTALLATION" ] && [ "$installation" = "$LIVE_INSTALLATION" ] && counters_cover "$LIVE_COUNTERS" "$restored"; then
    values="$(printf '%s\n' "$LIVE_COUNTERS" | awk -F'|' 'NF == 2 { printf "%s(\047%s\047, %d)", sep, $1, $2; sep = ", " }')"
    [ -n "$values" ] || return 0
    sql="INSERT INTO lot_code_counters (day, last_value) VALUES $values
      ON CONFLICT (day) DO UPDATE SET last_value = GREATEST(lot_code_counters.last_value, EXCLUDED.last_value);"
  else
    day="$(basename "$BACKUP")"
    day="${day#backup-}"
    sql="INSERT INTO lot_code_counters (day, last_value)
      SELECT t.today + n, $LOT_CODE_MARGIN FROM (SELECT (now() AT TIME ZONE 'UTC')::date AS today) t,
        generate_series(LEAST(DATE '${day%T*}' - t.today, 0) - $LOT_CODE_PAST_DAYS, 1) n
      ON CONFLICT (day) DO UPDATE SET last_value = lot_code_counters.last_value + $LOT_CODE_MARGIN;"
  fi
  printf '%s\n' "$sql" | db_sh 'psql -U "$POSTGRES_USER" -d "$1" -v ON_ERROR_STOP=1 -q -f -' sh "$LIVE_DB" || return 1
  if [ -n "$values" ]; then
    lb_log "Codici lotto: la numerazione prosegue da dove era arrivata, nessun codice già stampato si ripete."
  else
    lb_log "ATTENZIONE: gli ultimi codici lotto stampati dopo il backup non si possono sapere (il database in uso mancava, era incompleto, di un'altra installazione o più vecchio del backup)."
    lb_log "Per non ripeterli la numerazione salta avanti di $LOT_CODE_MARGIN: un codice come ...-$((LOT_CODE_MARGIN + 1)) è normale. Fai subito un backup nuovo (scripts/lan-backup.sh): contiene la numerazione aggiornata."
  fi
}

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
    LIVE_EXISTS=0
    if db_exists "$LIVE_DB"; then
      LIVE_EXISTS=1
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
    # Con il backend fermo: nessuna preparazione nuova tra la lettura e la cancellazione.
    [ "$LIVE_EXISTS" = "0" ] || read_lot_counters || lb_log "Codici lotto: numerazione del DB in uso non disponibile."
    : > "$COUNTERS_PENDING" || true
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
    # Un errore qui non ferma il restore: dati e servizi tornano comunque, l'errore si ripete alla fine.
    COUNTERS_OK=1
    if raise_lot_counters; then rm -f -- "$COUNTERS_PENDING"; else COUNTERS_OK=0; fi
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
    if [ "$COUNTERS_OK" = "0" ]; then
      # Esito 0 lo stesso: il restore c'è, e un errore fermerebbe a metà lan-rollback.sh.
      lb_err "la numerazione dei codici lotto NON è stata riportata avanti: le prossime etichette possono ripetere codici già stampati."
      lb_err "Prima di creare preparazioni ripeti il restore: scripts/lan-restore.sh --state-dir $STATE_DIR${FROM_DIR:+ --from $FROM_DIR} $(basename "$BACKUP") --replace-live"
    fi
    ;;
esac
