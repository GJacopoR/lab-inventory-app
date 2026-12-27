#!/usr/bin/env bash
# Controllo periodico del backup: lo esegue se manca quello del giorno e avvisa se manca da troppo
# tempo (audit D48, docs/release/lan-install.md §8.4). Lo lancia launchd ogni ora su macOS
# (scripts/lan-backup-macos.sh); a mano si può lanciare in qualsiasi momento.
#
# Uso: scripts/lan-backup-watch.sh [--state-dir DIR]
#
# A ogni esecuzione:
#   1. se l'ultimo backup valido è precedente all'ultimo orario previsto (LAN_BACKUP_SCHEDULE,
#      HH:MM, default 02:00) lancia scripts/lan-backup.sh. Un backup saltato a computer spento o
#      in stop parte quindi alla prima esecuzione utile;
#   2. se il backup fallisce mostra una notifica; se l'ultimo backup valido ha più di
#      LAN_BACKUP_ALERT_HOURS ore (default 36) mostra un avviso che resta a schermo.
#      Al massimo un avviso ogni 12 ore.
# Se non c'è nulla da fare non scrive nulla. Esito 0 se è tutto in ordine, 1 se il backup è
# fallito o manca da troppo tempo. Non cancella nulla e non legge segreti.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) [ -n "${2:-}" ] || { lb_err "--state-dir richiede una cartella."; exit 2; }; STATE_DIR="$2"; shift 2 ;;
    -h|--help) sed -n '2,18p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) lb_err "opzione sconosciuta: $1"; exit 2 ;;
  esac
done

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || { lb_err "$CONF non trovato."; exit 2; }
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
BDIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"; BDIR="${BDIR:-$STATE_DIR/backups}"
SCHEDULE="$(lb_conf_get "$CONF" LAN_BACKUP_SCHEDULE)"; SCHEDULE="${SCHEDULE:-02:00}"
lb_is_daily_time "$SCHEDULE" || { lb_err "LAN_BACKUP_SCHEDULE '$SCHEDULE' non è un orario HH:MM."; exit 2; }
ALERT_H="$(lb_alert_hours "$CONF")"
DOCKER_WAIT="${LAN_BACKUP_DOCKER_WAIT_S:-300}"
OSASCRIPT="${LAN_OSASCRIPT:-osascript}"
WATCH_STATE="$STATE_DIR/backup-watch.state"
ALERT_EVERY_S=$((12 * 3600))
NOW="${LAN_NOW:-$(date +%s)}"

# Il file di log di launchd (LAN_BACKUP_LOG, impostato dall'agente) non cresce all'infinito.
if [ -n "${LAN_BACKUP_LOG:-}" ] && [ -f "$LAN_BACKUP_LOG" ] && [ "$(lb_size "$LAN_BACKUP_LOG")" -gt 262144 ]; then
  KEEP="$(tail -n 400 "$LAN_BACKUP_LOG")"
  printf '%s\n' "$KEEP" > "$LAN_BACKUP_LOG"
fi

latest_backup() { lb_list_valid "$BDIR" 2>/dev/null | head -n 1 || true; }

# Avviso all'utente collegato al Mac. I testi passano come argomenti, mai dentro lo script.
# $1 = notifica | avviso (finestra che resta fino a "Ho capito", al massimo un'ora); $2 = testo
show_alert() {
  lb_log "AVVISO: $2"
  command -v "$OSASCRIPT" >/dev/null 2>&1 || return 0
  if [ "$1" = avviso ]; then
    "$OSASCRIPT" - "Backup di Lab Inventory" "$2" >/dev/null 2>&1 <<'EOF' || true
on run argv
  display alert (item 1 of argv) message (item 2 of argv) as critical buttons {"Ho capito"} default button 1 giving up after 3600
end run
EOF
  else
    "$OSASCRIPT" - "Backup di Lab Inventory" "$2" >/dev/null 2>&1 <<'EOF' || true
on run argv
  display notification (item 2 of argv) with title (item 1 of argv) sound name "Basso"
end run
EOF
  fi
}

# Al massimo un avviso dello stesso tipo ogni 12 ore.
alert_once() {
  local last
  last="$(lb_conf_get "$WATCH_STATE" "last_$1")"
  if lb_is_uint "$last" && [ $((NOW - last)) -lt "$ALERT_EVERY_S" ]; then
    lb_log "Avviso già mostrato meno di 12 ore fa: $2"
    return 0
  fi
  echo "last_$1=$NOW" >> "$WATCH_STATE"
  show_alert "$1" "$2"
}

wait_docker() {
  local waited=0
  while ! docker info >/dev/null 2>&1; do
    [ "$waited" -lt "$DOCKER_WAIT" ] || return 1
    sleep 5; waited=$((waited + 5))
  done
}

lock_active() {
  local pid
  pid="$(cat "$BDIR/.lock/pid" 2>/dev/null || true)"
  lb_is_uint "$pid" && ps -p "$pid" >/dev/null 2>&1
}

REASON=""
RETRY="Riprovo fra un'ora."
LATEST="$(latest_backup)"
LATEST_TS=0
[ -z "$LATEST" ] || LATEST_TS="$(lb_backup_epoch "$LATEST")"

if [ "$LATEST_TS" -lt "$(lb_last_schedule "$NOW" "$SCHEDULE")" ]; then
  if lock_active; then
    lb_log "Un altro backup o restore è in corso: riprovo alla prossima esecuzione."
    exit 0
  fi
  lb_log "Backup previsto alle $SCHEDULE non ancora fatto (ultimo: ${LATEST:-nessuno}): lo eseguo."
  if ! command -v docker >/dev/null 2>&1; then
    REASON="comando docker non trovato"
  elif ! wait_docker; then
    REASON="Docker non risponde (Docker Desktop è avviato?)"
  elif ! "$ROOT/scripts/lan-backup.sh" --state-dir "$STATE_DIR"; then
    REASON="$(sed -n 's/^Passo: //p' "$BDIR/BACKUP_FAILED" 2>/dev/null | head -n 1)"
    REASON="errore al passo: ${REASON:-sconosciuto}"
  fi
  LATEST="$(latest_backup)"
  LATEST_TS=0
  [ -z "$LATEST" ] || LATEST_TS="$(lb_backup_epoch "$LATEST")"
  [ -n "${LAN_NOW:-}" ] || NOW="$(date +%s)"
fi
# Il backup locale c'è ma un passo successivo è fallito (di solito la copia esterna): non si
# ripete fino al prossimo orario, quindi si continua ad avvisare.
if [ -f "$BDIR/BACKUP_FAILED" ] && [ "$LATEST_TS" -ge "$(lb_last_schedule "$NOW" "$SCHEDULE")" ]; then
  REASON="$(sed -n 's/^Passo: //p' "$BDIR/BACKUP_FAILED" | head -n 1)"
  REASON="errore al passo: ${REASON:-sconosciuto}"
  RETRY="Il backup locale è valido. Collega la destinazione e lancia ./inventory backup."
fi

if [ "$LATEST_TS" -eq 0 ]; then
  WHEN="Non esiste nessun backup."
else
  WHEN="L'ultimo backup riuscito è del $(lb_date "$LATEST_TS" '+%d/%m/%Y alle %H:%M')."
fi
HELP="Nel Terminale: ./inventory status"
if [ $((NOW - LATEST_TS)) -gt $((ALERT_H * 3600)) ]; then
  alert_once avviso "Nessun backup riuscito nelle ultime $ALERT_H ore. $WHEN${REASON:+ Motivo: $REASON.} $HELP"
  exit 1
fi
if [ -n "$REASON" ]; then
  alert_once notifica "Il backup non è completo: $REASON. $WHEN $RETRY $HELP"
  exit 1
fi
rm -f -- "$WATCH_STATE"
