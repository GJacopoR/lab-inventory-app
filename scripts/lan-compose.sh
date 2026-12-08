#!/usr/bin/env bash
# Wrapper di "docker compose" per il rilascio in LAN (PR-10b, docs/release/lan-install.md).
#
# Uso: scripts/lan-compose.sh [--state-dir DIR] <argomenti di docker compose>
#   es. scripts/lan-compose.sh ps
#       scripts/lan-compose.sh logs --tail 100 backend
#       scripts/lan-compose.sh restart backend
#
# La cartella di stato (default: $LAN_STATE_DIR, altrimenti deploy/lan/state) contiene lan.conf,
# secrets/ e certs/ create da lan-install.sh. Il wrapper rifiuta "down -v"/"--volumes" e
# "down --rmi": cancellerebbero i dati del DB, gli upload o le immagini in uso.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
COMPOSE_FILE="$ROOT/deploy/lan/compose.yaml"
STATE_DIR="${LAN_STATE_DIR:-$ROOT/deploy/lan/state}"

if [ "${1:-}" = "--state-dir" ]; then
  [ -n "${2:-}" ] || { echo "Errore: --state-dir richiede una cartella." >&2; exit 2; }
  STATE_DIR="$2"
  shift 2
fi

if [ $# -eq 0 ]; then
  sed -n '2,11p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
  exit 2
fi

CONF="$STATE_DIR/lan.conf"
if [ ! -f "$CONF" ]; then
  echo "Errore: $CONF non trovato. Esegui prima scripts/lan-install.sh." >&2
  exit 1
fi

# Protezione dei volumi: nessun "down" che cancella volumi o immagini.
if [ "$1" = "down" ]; then
  for arg in "$@"; do
    case "$arg" in
      -v|--volumes|--volumes=*|--rmi|--rmi=*)
        echo "Errore: '$arg' con down cancellerebbe dati del rilascio LAN; operazione rifiutata." >&2
        echo "Per fermare lo stack: scripts/lan-compose.sh down (i volumi restano)." >&2
        exit 1
        ;;
    esac
  done
fi

# Dalla radice del repository: con bake (default delle versioni recenti di Compose) i file di
# build fuori dalla cartella corrente richiederebbero un permesso esplicito (--allow=fs.read).
CONF="$(cd "$(dirname "$CONF")" && pwd)/lan.conf"
cd "$ROOT"
exec docker compose -f "$COMPOSE_FILE" --env-file "$CONF" "$@"
