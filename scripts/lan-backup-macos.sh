#!/usr/bin/env bash
# Backup pianificato su macOS con launchd (audit D48, docs/release/lan-install.md §8.4).
#
# Uso: scripts/lan-backup-macos.sh [--state-dir DIR] [comando]
#
# Comandi:
#   plan      (default) Mostra cosa verrebbe installato e i controlli. Non scrive e non avvia nulla.
#   install   Scrive l'agente in ~/Library/LaunchAgents e lo attiva. Se il backup del giorno manca
#             parte subito. Idempotente.
#   remove    Disattiva e cancella l'agente. I backup restano.
#   status    Stato dell'agente, ultimo backup e ultime righe del log.
#
# L'agente gira come l'utente collegato, senza permessi di root, perché Docker Desktop funziona solo
# nella sessione dell'utente. Ogni ora e all'accesso esegue scripts/lan-backup-watch.sh, che fa il
# backup se manca quello del giorno e avvisa se manca da troppo tempo.
# Impostazioni in lan.conf: LAN_BACKUP_SCHEDULE (HH:MM, default 02:00) e LAN_BACKUP_ALERT_HOURS
# (default 36). Su Linux si usa il timer di systemd (scripts/lan-install.sh).
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
ACTION="plan"
usage() { sed -n '2,19p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; }
fail() { echo "Errore: $*" >&2; exit 1; }
while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) [ -n "${2:-}" ] || fail "--state-dir richiede una cartella."; STATE_DIR="$2"; shift 2 ;;
    plan|install|remove|status) ACTION="$1"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) usage >&2; fail "comando o opzione sconosciuta: $1" ;;
  esac
done

[ "$(lb_os)" = Darwin ] || fail "launchd esiste solo su macOS. Su Linux: sudo scripts/lan-install.sh --state-dir $STATE_DIR --install-backup-timer"
[ "$(id -u)" != 0 ] || fail "non usare sudo: l'agente è dell'utente che usa Docker Desktop."
CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || fail "$CONF non trovato: esegui prima l'installazione."
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
case "$PROJECT" in ''|*[!a-z0-9_-]*) fail "COMPOSE_PROJECT_NAME non valido in lan.conf." ;; esac
SCHEDULE="$(lb_conf_get "$CONF" LAN_BACKUP_SCHEDULE)"; SCHEDULE="${SCHEDULE:-02:00}"
lb_is_daily_time "$SCHEDULE" || fail "LAN_BACKUP_SCHEDULE '$SCHEDULE': su macOS serve un orario HH:MM, un backup al giorno."
ALERT_H="$(lb_alert_hours "$CONF")"
BDIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"; BDIR="${BDIR:-$STATE_DIR/backups}"
CDIR="$(lb_conf_get "$CONF" LAN_BACKUP_COPY_DIR)"
LABEL="$(lb_agent_label "$PROJECT")"
PLIST="$(lb_agent_file "$PROJECT")"
LOG="$STATE_DIR/backup-macos.txt"
LAUNCHCTL="${LAN_LAUNCHCTL:-launchctl}"
DOMAIN="gui/$(id -u)"

# launchd parte con un PATH minimo: si aggiunge la cartella del comando docker di questo utente.
agent_path() {
  local docker_dir=""
  docker_dir="$(command -v docker 2>/dev/null || true)"
  [ -z "$docker_dir" ] || docker_dir="$(dirname "$docker_dir")"
  case "$docker_dir" in ''|/usr/bin|/bin|/usr/local/bin) echo "/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" ;;
    *) echo "$docker_dir:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin" ;; esac
}
plist() { lb_agent_plist "$LABEL" "$ROOT" "$STATE_DIR" "$LOG" "$(agent_path)"; }

agent_state_text() {
  case "$(lb_agent_state "$PROJECT")" in
    active) echo "attivo" ;;
    not-loaded) echo "file presente ma agente non caricato (rilancia install)" ;;
    *) echo "non installato" ;;
  esac
}
latest_text() {
  local last age
  last="$(lb_list_valid "$BDIR" 2>/dev/null | head -n 1 || true)"
  [ -n "$last" ] || { echo "nessuno in $BDIR"; return; }
  age=$(( ($(date +%s) - $(lb_backup_epoch "$last")) / 3600 ))
  echo "$last ($age ore fa)"
}

case "$ACTION" in
  plan)
    echo "Backup pianificato su macOS: PIANO (nessuna modifica)"
    echo
    echo "  progetto            $PROJECT"
    echo "  agente              $LABEL: $(agent_state_text)"
    echo "  file dell'agente    $PLIST"
    echo "  quando              ogni ora e all'accesso; backup dovuto dalle $SCHEDULE"
    echo "  avviso              nessun backup riuscito da $ALERT_H ore"
    echo "  cartella backup     $BDIR"
    echo "  ultimo backup       $(latest_text)"
    echo "  copia esterna       ${CDIR:-non configurata (LAN_BACKUP_COPY_DIR): i backup restano solo su questo computer}"
    echo "  log                 $LOG"
    echo
    echo "Controlli"
    if command -v docker >/dev/null 2>&1; then echo "  docker              $(command -v docker)"; else echo "  docker              NON TROVATO: installa o avvia Docker Desktop prima di procedere"; fi
    for d in "$ROOT" "$STATE_DIR" "$BDIR" "$CDIR"; do
      case "$d" in
        "$HOME"/Desktop*|"$HOME"/Documents*|"$HOME"/Downloads*|/Volumes/*)
          echo "  permessi            $d è protetta da macOS: al primo backup consenti l'accesso (guida §8.4)" ;;
      esac
    done
    echo
    echo "Contenuto del file"
    plist | sed 's/^/  /'
    echo
    echo "Per attivarlo:  ./inventory backup-schedule install"
    echo "Per toglierlo:  ./inventory backup-schedule remove"
    ;;
  install)
    command -v docker >/dev/null 2>&1 || fail "docker non trovato: installa o avvia Docker Desktop."
    TMP="$(mktemp)"
    trap 'rm -f -- "$TMP"' EXIT
    plist > "$TMP"
    if cmp -s "$TMP" "$PLIST" && [ "$(lb_agent_state "$PROJECT")" = active ]; then
      echo "Agente $LABEL già installato e aggiornato."
      exit 0
    fi
    mkdir -p "$(dirname "$PLIST")"
    "$LAUNCHCTL" bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    cp "$TMP" "$PLIST"
    chmod 644 "$PLIST"
    "$LAUNCHCTL" bootstrap "$DOMAIN" "$PLIST" || fail "launchctl non ha caricato $PLIST. Il file resta: rilancia install, oppure remove per toglierlo."
    echo "Agente $LABEL attivo: controllo ogni ora, backup dalle $SCHEDULE, avviso dopo $ALERT_H ore."
    echo "Se il backup di oggi manca, parte adesso. Controlla fra qualche minuto: ./inventory backup-schedule status"
    ;;
  remove)
    if [ "$(lb_agent_state "$PROJECT")" = missing ]; then
      echo "Nessun agente installato per $PROJECT."
      exit 0
    fi
    "$LAUNCHCTL" bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    rm -f -- "$PLIST"
    echo "Agente $LABEL rimosso. I backup esistenti non sono stati toccati."
    ;;
  status)
    echo "  agente              $LABEL: $(agent_state_text)"
    echo "  ultimo esito        $("$LAUNCHCTL" print "$DOMAIN/$LABEL" 2>/dev/null | sed -n 's/^[[:space:]]*last exit code = //p' | head -n 1 | grep . || echo '-')"
    echo "  ultimo backup       $(latest_text)"
    [ ! -f "$BDIR/BACKUP_FAILED" ] || sed 's/^/  /' "$BDIR/BACKUP_FAILED"
    if [ -f "$LOG" ]; then echo "  log ($LOG), ultime righe:"; tail -n 15 "$LOG" | sed 's/^/    /'; else echo "  log                 ancora vuoto"; fi
    ;;
esac
