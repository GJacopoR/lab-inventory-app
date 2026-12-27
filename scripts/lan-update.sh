#!/usr/bin/env bash
# Update del rilascio in LAN a un tag di rilascio (PR-10d, docs/release/lan-install.md §9).
#
# Uso:
#   scripts/lan-update.sh [--state-dir DIR] <TAG> [opzioni]
#
# Il repository in cui sta questo script è il checkout di esercizio (es. /opt/inventory-app):
# non deve avere modifiche ai file tracciati. In ordine:
#   1. git fetch dei tag (se c'è il remote origin) e controllo che TAG esista;
#   2. build delle immagini <prefisso>-backend:TAG (e -web:TAG se lo stack ha web) da un'esportazione
#      del tag, mentre la versione in uso continua a servire;
#   3. backup completo (scripts/lan-backup.sh): se fallisce, l'update non parte;
#   4. check-data con la NUOVA immagine sul DB in uso: con violazioni l'update non parte;
#   5. copia dei log di backend e web in <stato>/logs/ (i container vengono ricreati), poi
#      fermo di backend e web, migrazione (alembic upgrade head) in un container una tantum con la
#      nuova immagine. Se fallisce (transazione unica: lo schema resta com'era) riparte la
#      versione precedente;
#   6. switch: LAN_IMAGE_TAG=TAG in lan.conf, "git checkout --detach TAG", avvio di backend e web
#      con attesa dei controlli di salute, /ready dal backend e, se c'è web, attraverso nginx;
#   7. se il passo 6 fallisce: copia dei log di TAG in <stato>/logs/ e rollback automatico
#      (scripts/lan-rollback.sh), salvo --no-auto-rollback.
# Il servizio OCR non viene toccato (immagine in LAN_OCR_IMAGE). La versione precedente resta
# in release.previous per lan-rollback.sh; ogni update finisce in releases.log.
#
# Opzioni:
#   --state-dir DIR        Cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state)
#   --allow-ref            Accetta anche un commit o un ramo invece di un tag (prove, emergenze)
#   --skip-fetch           Non esegue git fetch (server senza accesso al repository remoto)
#   --no-auto-rollback     Se la nuova versione non diventa sana, non torna indietro da solo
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
TAG=""
ALLOW_REF=0
FETCH=1
AUTO_ROLLBACK=1
WAIT_TIMEOUT=300

usage() { sed -n '2,30p' "$HERE/lan-update.sh" | sed 's/^# \{0,1\}//'; }
fail() { lb_err "$*"; exit 1; }
need_value() { [ -n "${2:-}" ] || fail "$1 richiede un valore."; }
step() { echo; lb_log "==> $*"; }

while [ $# -gt 0 ]; do
  case "$1" in
    --state-dir) need_value "$1" "${2:-}"; STATE_DIR="$2"; shift 2 ;;
    --allow-ref) ALLOW_REF=1; shift ;;
    --skip-fetch) FETCH=0; shift ;;
    --no-auto-rollback) AUTO_ROLLBACK=0; shift ;;
    --wait-timeout) need_value "$1" "${2:-}"; WAIT_TIMEOUT="$2"; shift 2 ;;
    -h|--help) usage; lr_cleanup_reexec; exit 0 ;;
    -*) usage >&2; fail "opzione sconosciuta: $1" ;;
    *) [ -z "$TAG" ] || fail "un solo tag per volta."; TAG="$1"; shift ;;
  esac
done

[ -n "$TAG" ] || { usage >&2; fail "indica il tag di rilascio (es. v1.2.0)."; }
lr_valid_tag "$TAG" || fail "tag non valido: '$TAG' (lettere, cifre, '.', '_' e '-')."
lb_is_uint "$WAIT_TIMEOUT" || fail "--wait-timeout non valido: $WAIT_TIMEOUT"

CONF="$STATE_DIR/lan.conf"
[ -f "$CONF" ] || fail "$CONF non trovato: esegui prima scripts/lan-install.sh."
STATE_DIR="$(lb_abs_dir "$STATE_DIR")"
CONF="$STATE_DIR/lan.conf"
PROJECT="$(lb_conf_get "$CONF" COMPOSE_PROJECT_NAME)"
PREFIX="$(lb_conf_get "$CONF" LAN_IMAGE_PREFIX)"
PREFIX="${PREFIX:-inventory-lan}"
CUR_TAG="$(lb_conf_get "$CONF" LAN_IMAGE_TAG)"
CUR_TAG="${CUR_TAG:-local}"
HTTPS_PORT="$(lb_conf_get "$CONF" LAN_HTTPS_PORT)"
BIND_ADDRESS="$(lb_conf_get "$CONF" LAN_BIND_ADDRESS)"

compose() { "$ROOT/scripts/lan-compose.sh" --state-dir "$STATE_DIR" "$@"; }
# Compose della NUOVA versione: compose.yaml esportato dal tag, immagini con il nuovo tag
# (la variabile d'ambiente prevale su --env-file nell'interpolazione).
# Dalla radice dell'albero esportato: con bake i file di build devono stare sotto la cartella corrente.
newcompose() { (cd "$BUILD_DIR" && LAN_IMAGE_TAG="$TAG" docker compose -f "$BUILD_DIR/deploy/lan/compose.yaml" --env-file "$CONF" "$@"); }
db_sh() { compose exec -T db sh -c "$@"; }
running() { [ -n "$(compose ps --status running -q "$1" 2>/dev/null)" ]; }
has_container() { [ -n "$(compose ps -a -q "$1" 2>/dev/null)" ]; }
# Copia dei log della versione $1 che sta per fermarsi (D26): i container nuovi partono con i log vuoti.
# Per ogni servizio le ultime 100.000 righe, al massimo 10 MB; restano gli ultimi 5 file.
save_logs() {
  local tag="$1" dir="$STATE_DIR/logs" file tmp s old
  file="$dir/$tag-$(date -u +%Y%m%dT%H%M%SZ).txt"
  tmp="$file.tmp"
  mkdir -p "$dir" && chmod 700 "$dir" || return 1
  (umask 077 && : > "$tmp") || return 1
  for s in $SERVICES; do
    { echo "=== $s ($tag)" && compose logs --no-color --timestamps --tail 100000 "$s" 2>&1 | tail -c 10000000; } >> "$tmp" \
      || { rm -f -- "$tmp"; return 1; }
  done
  mv -- "$tmp" "$file" || return 1
  # shellcheck disable=SC2012
  ls -1t "$dir"/*-????????T??????Z.txt | tail -n +6 | while IFS= read -r old; do rm -f -- "$old"; done
  lb_log "Log della versione $tag salvati in $file."
}
db_revision() { db_sh 'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Atc "SELECT version_num FROM alembic_version"' | tr -d '\r' | head -n 1; }

# --- 1. Repository e tag ------------------------------------------------------------------------
step "Controlli: repository $ROOT, progetto $PROJECT, versione in uso $CUR_TAG"
git -C "$ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1 || fail "$ROOT non è un repository git."
lr_git_clean "$ROOT" || fail "il repository $ROOT ha modifiche ai file tracciati: l'update le perderebbe. Annullale o salvale prima."
if [ "$FETCH" = "1" ] && git -C "$ROOT" remote get-url origin >/dev/null 2>&1; then
  git -C "$ROOT" fetch --tags --quiet origin || fail "git fetch dei tag non riuscito (usa --skip-fetch se il server non raggiunge il repository)."
fi
if [ "$ALLOW_REF" = "1" ]; then
  NEW_COMMIT="$(git -C "$ROOT" rev-parse -q --verify "$TAG^{commit}" || true)"
else
  NEW_COMMIT="$(git -C "$ROOT" rev-parse -q --verify "refs/tags/$TAG^{commit}" || true)"
fi
[ -n "$NEW_COMMIT" ] || fail "tag '$TAG' non trovato nel repository (tag disponibili: git tag --list)."
CUR_COMMIT="$(git -C "$ROOT" rev-parse HEAD)"
if [ "$NEW_COMMIT" = "$CUR_COMMIT" ] && [ "$TAG" = "$CUR_TAG" ]; then
  lb_log "Già alla versione $TAG ($CUR_COMMIT): nulla da fare."
  lr_cleanup_reexec
  exit 0
fi

lb_lock_acquire "$STATE_DIR" || exit 1
BUILD_DIR="$STATE_DIR/.build-$TAG"
STEP="avvio"
on_exit() {
  local code=$?
  rm -rf -- "$BUILD_DIR"
  lb_lock_release "$STATE_DIR"
  if [ "$code" -ne 0 ]; then
    lr_log_release "$STATE_DIR" update "$CUR_TAG" "$TAG" "fallito: $STEP"
    lb_err "update a $TAG non riuscito al passo '$STEP'."
  fi
  lr_cleanup_reexec
  exit "$code"
}
trap on_exit EXIT

running db || fail "il container db del progetto $PROJECT non è in esecuzione."
SERVICES="backend"
BUILD_SERVICES="backend"
if has_container web; then SERVICES="backend web"; BUILD_SERVICES="backend web"; fi
lb_log "Servizi da aggiornare: $SERVICES (db e ocr non cambiano)."

# --- 2. Build -----------------------------------------------------------------------------------
STEP="build delle immagini $TAG"
step "Build di $BUILD_SERVICES da $TAG ($NEW_COMMIT), la versione in uso continua a servire"
rm -rf -- "$BUILD_DIR"
lr_export_tree "$ROOT" "$NEW_COMMIT" "$BUILD_DIR"
T0="$(date +%s)"
# shellcheck disable=SC2086
newcompose build $BUILD_SERVICES
lb_log "Build completata in $(( $(date +%s) - T0 )) s: $PREFIX-backend:$TAG."

# --- 3. Backup ----------------------------------------------------------------------------------
STEP="backup prima dell'update"
step "Backup prima dell'update"
"$ROOT/scripts/lan-backup.sh" --state-dir "$STATE_DIR"
BACKUP_DIR="$(lb_conf_get "$CONF" LAN_BACKUP_DIR)"
BACKUP_DIR="${BACKUP_DIR:-$STATE_DIR/backups}"
BACKUP="$(cat "$BACKUP_DIR/LAST_SUCCESS")"
lb_log "Backup: $BACKUP"

# --- 4. check-data ------------------------------------------------------------------------------
STEP="check-data con la nuova versione"
step "Controllo dei dati (python -m app.cli check-data, immagine $TAG)"
set +e
newcompose run --rm --no-deps -T migrate python -m app.cli check-data
CHECK=$?
set -e
case "$CHECK" in
  0) lb_log "check-data: nessuna violazione." ;;
  1) fail "check-data ha trovato dati che violano i vincoli della nuova versione: update annullato, nulla è cambiato (runbook-m1b §7)." ;;
  *) fail "check-data non eseguito (codice $CHECK): update annullato, nulla è cambiato." ;;
esac

# --- 5. Migrazione ------------------------------------------------------------------------------
REV_BEFORE="$(db_revision)"
RESTART=""
for s in $SERVICES; do if running "$s"; then RESTART="$RESTART $s"; fi; done
save_logs "$CUR_TAG" || lb_log "Attenzione: log della versione $CUR_TAG non salvati; l'update prosegue."
STEP="migrazione"
step "Fermo di$RESTART e migrazione (revisione attuale ${REV_BEFORE:-nessuna})"
T_DOWN="$(date +%s)"
# shellcheck disable=SC2086
[ -z "$RESTART" ] || compose stop $RESTART
if ! newcompose run --rm --no-deps -T migrate; then
  lb_err "migrazione fallita: lo schema resta alla revisione $REV_BEFORE (transazione annullata)."
  if [ -n "$RESTART" ]; then
    # shellcheck disable=SC2086
    compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" $RESTART || true
    lb_log "Versione precedente ($CUR_TAG) di nuovo in esercizio."
  fi
  fail "migrazione a $TAG non riuscita."
fi
REV_AFTER="$(db_revision)"
lb_log "Migrazione: $REV_BEFORE -> $REV_AFTER."

# --- 6. Switch ----------------------------------------------------------------------------------
STEP="switch a $TAG"
step "Switch a $TAG"
{
  echo "tag=$CUR_TAG"
  echo "commit=$CUR_COMMIT"
  echo "revision=$REV_BEFORE"
  echo "backup=$BACKUP"
  echo "replaced_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$STATE_DIR/release.previous"
lr_conf_set "$CONF" LAN_IMAGE_TAG "$TAG"
git -C "$ROOT" checkout --quiet --detach "$NEW_COMMIT"
{
  echo "tag=$TAG"
  echo "commit=$NEW_COMMIT"
  echo "revision=$REV_AFTER"
  echo "installed_at_utc=$(date -u +%Y-%m-%dT%H:%M:%SZ)"
} > "$STATE_DIR/release.current"

healthy=1
# shellcheck disable=SC2086
compose up -d --wait --wait-timeout "$WAIT_TIMEOUT" db migrate $SERVICES || healthy=0
if [ "$healthy" = "1" ]; then
  img="$(docker inspect -f '{{.Config.Image}}' "$(compose ps -q backend)" 2>/dev/null || true)"
  [ "$img" = "$PREFIX-backend:$TAG" ] || { lb_err "il backend usa l'immagine '$img' invece di $PREFIX-backend:$TAG."; healthy=0; }
fi
if [ "$healthy" = "1" ]; then
  compose exec -T backend python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/ready', timeout=8).status == 200 else 1)" \
    || { lb_err "/ready del backend non risponde 200."; healthy=0; }
fi
if [ "$healthy" = "1" ] && running web; then
  host="${BIND_ADDRESS:-127.0.0.1}"; [ "$host" != "0.0.0.0" ] || host="127.0.0.1"
  code="$(curl -sk --max-time 10 -o /dev/null -w '%{http_code}' "https://$host:${HTTPS_PORT:-443}/ready" || true)"
  [ "$code" = "200" ] || { lb_err "/ready attraverso nginx ha risposto '$code'."; healthy=0; }
fi
DOWNTIME=$(( $(date +%s) - T_DOWN ))

if [ "$healthy" != "1" ]; then
  if [ "$AUTO_ROLLBACK" = "1" ]; then
    STEP="controlli di salute di $TAG (rollback automatico eseguito)"
    lb_err "la nuova versione non è sana: rollback automatico a $CUR_TAG."
    # Il rollback ricrea i container: il motivo del guasto è solo nei loro log.
    save_logs "$TAG" || lb_log "Attenzione: log della versione $TAG non salvati; il rollback prosegue."
    lb_lock_release "$STATE_DIR"
    "$ROOT/scripts/lan-rollback.sh" --state-dir "$STATE_DIR" --wait-timeout "$WAIT_TIMEOUT" \
      || lb_err "anche il rollback automatico è fallito: vedi docs/release/lan-install.md §9.5."
  else
    STEP="controlli di salute di $TAG (nessun rollback automatico)"
    lb_err "la nuova versione non è sana. Per tornare a $CUR_TAG: scripts/lan-rollback.sh --state-dir $STATE_DIR"
  fi
  exit 1
fi

STEP="fine"
lr_log_release "$STATE_DIR" update "$CUR_TAG" "$TAG" ok "$REV_BEFORE" "$REV_AFTER" "$BACKUP" "fermo ${DOWNTIME}s"
lb_log "UPDATE COMPLETATO: $CUR_TAG -> $TAG (revisione $REV_AFTER, servizio fermo per $DOWNTIME s, backup $BACKUP)."
lb_log "Per tornare indietro: scripts/lan-rollback.sh --state-dir $STATE_DIR"
