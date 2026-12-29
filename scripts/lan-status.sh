#!/usr/bin/env bash
# Stato del rilascio in LAN, in sola lettura (PR-10d, docs/release/lan-install.md §9).
#
# Uso: scripts/lan-status.sh [--state-dir DIR]
#
# Mostra versione in esercizio e versione per il rollback, servizi e salute, /ready,
# revisione Alembic, ultimo backup (età, fallimenti, prova di restore), copia fuori sede,
# timer di backup, scadenza del certificato e spazio libero. Non modifica nulla.
# Esito 0 se tutto è in ordine, 1 se c'è almeno un problema (servizi non sani, /ready non 200,
# ultimo backup fallito o più vecchio di LAN_BACKUP_ALERT_HOURS ore (lan.conf, default 36; variabile
# LAN_STATUS_BACKUP_MAX_AGE_H per una sola esecuzione), backup non pianificato,
# certificato in scadenza entro LAN_STATUS_CERT_MIN_DAYS giorni, default 14): adatto anche a
# un controllo periodico.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# shellcheck source=lib/lan-backup-lib.sh
. "$ROOT/scripts/lib/lan-backup-lib.sh"

STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"
if [ "${1:-}" = "--state-dir" ]; then
  [ -n "${2:-}" ] || { lb_err "--state-dir richiede una cartella."; exit 2; }
  STATE_DIR="$2"; shift 2
fi
case "${1:-}" in -h|--help) sed -n '2,14p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'; exit 0 ;; esac
[ $# -eq 0 ] || { lb_err "opzione sconosciuta: $1"; exit 2; }

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || { lb_err "$CONF non trovato."; exit 1; }
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
MAX_AGE_H="${LAN_STATUS_BACKUP_MAX_AGE_H:-$(lb_alert_hours "$CONF")}"
CERT_MIN_DAYS="${LAN_STATUS_CERT_MIN_DAYS:-14}"

PROBLEMS=0
ok() { printf '  %-22s %s\n' "$1" "$2"; }
bad() { printf '  %-22s %s  <-- PROBLEMA\n' "$1" "$2"; PROBLEMS=$((PROBLEMS + 1)); }
warn() { printf '  %-22s %s  (attenzione)\n' "$1" "$2"; }
compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }
running() { [ -n "$(compose ps --status running -q "$1" 2>/dev/null)" ]; }

PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
TAG="$(lb_conf_get "$CONF" LAN_IMAGE_TAG)"
echo "Lab Inventory - stato del progetto $PROJECT ($(date '+%Y-%m-%d %H:%M:%S'))"

echo
echo "Versione"
ok "in esercizio" "${TAG:-local} (LAN_IMAGE_TAG)"
URL="$(lb_conf_get "$CONF" LAN_PUBLIC_ORIGIN)"
ok "URL" "${URL:-https://$(lb_conf_get "$CONF" LAN_SERVER_NAME)}/"
if git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  ok "checkout" "$(git -C "$ROOT" describe --tags --always 2>/dev/null) ($(git -C "$ROOT" rev-parse --short HEAD))"
  [ -z "$(git -C "$ROOT" status --porcelain --untracked-files=no)" ] || warn "checkout" "modifiche ai file tracciati: l'update le rifiuterà"
fi
if [ -f "$STATE_DIR/release.current" ]; then
  ok "installata il" "$(lb_conf_get "$STATE_DIR/release.current" installed_at_utc)"
fi
if [ -f "$STATE_DIR/release.previous" ]; then
  ok "rollback possibile a" "$(lb_conf_get "$STATE_DIR/release.previous" tag) (backup $(lb_conf_get "$STATE_DIR/release.previous" backup))"
else
  ok "rollback" "nessun update da annullare"
fi
if [ -f "$STATE_DIR/releases.log" ]; then
  ok "ultimo evento" "$(tail -n 1 "$STATE_DIR/releases.log" | tr '\t' ' ')"
fi

echo
echo "Servizi"
for s in db migrate backend web ocr; do
  cid="$(compose ps -a -q "$s" 2>/dev/null || true)"
  if [ -z "$cid" ]; then
    case "$s" in web|ocr) warn "$s" "nessun container" ;; migrate) ok "$s" "nessun container" ;; *) bad "$s" "nessun container" ;; esac
    continue
  fi
  st="$(docker inspect -f '{{.State.Status}}{{if .State.Health}} {{.State.Health.Status}}{{end}} {{.Config.Image}}' "$cid" 2>/dev/null || echo '?')"
  case "$s:$st" in
    migrate:exited*) ok "$s" "$st" ;;
    *:"running healthy "*) ok "$s" "$st" ;;
    ocr:*) warn "$s" "$st" ;;
    *) bad "$s" "$st" ;;
  esac
done

echo
echo "Salute e schema"
if running backend; then
  ready="$(compose exec -T backend python -c "import urllib.request; print(urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=8).read().decode())" 2>/dev/null | tr -d '\r' || true)"
  case "$ready" in *'"db":true'*|*'"db": true'*) ok "/ready (backend)" "$ready" ;; *) bad "/ready (backend)" "${ready:-nessuna risposta 200}" ;; esac
else
  bad "/ready (backend)" "backend non in esecuzione"
fi
if running web; then
  host="$(lb_conf_get "$CONF" LAN_BIND_ADDRESS)"; host="${host:-127.0.0.1}"; [ "$host" != "0.0.0.0" ] || host="127.0.0.1"
  port="$(lb_conf_get "$CONF" LAN_HTTPS_PORT)"
  code="$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://$host:${port:-443}/ready" || true)"
  [ "$code" = "200" ] && ok "/ready (nginx)" "200" || bad "/ready (nginx)" "$code"
fi
if running db; then
  rev="$(compose exec -T db sh -c 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT version_num FROM alembic_version"' 2>/dev/null | tr -d '\r' || true)"
  [ -n "$rev" ] && ok "revisione Alembic" "$rev" || bad "revisione Alembic" "non leggibile"
  ! lb_restore_incomplete "$STATE_DIR" || bad "restore" "interrotto a metà, database incompleto. $(lb_restore_note "$STATE_DIR") Cosa fare: lan-install.md §9.5"
fi

echo
echo "Backup"
BDIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"; BDIR="${BDIR:-$STATE_DIR/backups}"
CDIR="$(lb_conf_get "$CONF" LAN_BACKUP_COPY_DIR)"
if [ -f "$BDIR/BACKUP_FAILED" ]; then bad "ultimo backup" "FALLITO: $(head -n 2 "$BDIR/BACKUP_FAILED" | tr '\n' ' ')"; fi
last="$(lb_list_valid "$BDIR" 2>/dev/null | head -n 1 || true)"
if [ -z "$last" ]; then
  bad "ultimo backup" "nessun backup in $BDIR"
else
  d="${last#backup-}"
  age_h=$(( ($(date +%s) - $(lb_backup_epoch "$last")) / 3600 ))
  when="${d:0:4}-${d:4:2}-${d:6:2} ${d:9:2}:${d:11:2} UTC"
  if [ "$age_h" -le "$MAX_AGE_H" ]; then ok "ultimo backup" "$last ($when, $age_h h fa)"; else bad "ultimo backup" "$last ($when, $age_h h fa, oltre $MAX_AGE_H h)"; fi
  # Un backup fallito è già segnalato sopra (BACKUP_FAILED) come problema.
  [ -f "$BDIR/BACKUP_FAILED" ] || ok "esito ultimo backup" "OK"
  ok "backup conservati" "$(lb_list_valid "$BDIR" | wc -l | tr -d ' ') in $BDIR"
fi
if [ -f "$BDIR/LAST_RESTORE_CHECK" ]; then ok "prova di restore" "$(cat "$BDIR/LAST_RESTORE_CHECK")"; else warn "prova di restore" "mai eseguita (scripts/lan-restore.sh latest --check)"; fi
if [ -z "$CDIR" ]; then
  warn "copia fuori sede" "non configurata (LAN_BACKUP_COPY_DIR)"
elif [ -f "$CDIR/$LB_MARKER" ]; then
  ok "copia fuori sede" "$CDIR, ultimo: $(lb_list_valid "$CDIR" | head -n 1)"
else
  bad "copia fuori sede" "$CDIR non montata o senza $LB_MARKER"
fi
if [ -d "$BDIR" ]; then
  ok "spazio libero" "$(df -Pk "$BDIR" | awk 'NR == 2 {printf "%.1f GB su %.1f GB", $4 / 1048576, $2 / 1048576}') ($BDIR)"
fi
if [ "$(lb_os)" = Darwin ]; then
  case "$(lb_agent_state "$PROJECT")" in
    active) ok "backup pianificato" "attivo (launchd, controllo ogni ora)" ;;
    not-loaded) bad "backup pianificato" "agente presente ma non caricato: ./inventory backup-schedule install" ;;
    *) bad "backup pianificato" "NO: ./inventory backup-schedule plan per vedere cosa installa" ;;
  esac
elif command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
  t="$(systemctl is-active "$PROJECT-backup.timer" 2>/dev/null || true)"
  [ "$t" = "active" ] && ok "timer di backup" "attivo" || bad "timer di backup" "${t:-assente} ($PROJECT-backup.timer)"
else
  warn "timer di backup" "systemd non disponibile: controlla la pianificazione con cron"
fi

echo
echo "Certificato"
CERT_DIR="$(lb_conf_get "$CONF" LAN_CERT_DIR)"; CERT_DIR="${CERT_DIR:-$STATE_DIR/certs}"
if [ -f "$CERT_DIR/fullchain.pem" ]; then
  end="$(openssl x509 -enddate -noout -in "$CERT_DIR/fullchain.pem" 2>/dev/null | sed 's/^notAfter=//')"
  if openssl x509 -checkend $((CERT_MIN_DAYS * 86400)) -noout -in "$CERT_DIR/fullchain.pem" >/dev/null 2>&1; then
    ok "scadenza" "$end"
  else
    bad "scadenza" "$end (entro $CERT_MIN_DAYS giorni o già scaduto)"
  fi
else
  bad "certificato" "fullchain.pem assente in $CERT_DIR"
fi

echo
if [ "$PROBLEMS" -eq 0 ]; then echo "Esito: OK"; exit 0; fi
echo "Esito: $PROBLEMS problemi"
exit 1
