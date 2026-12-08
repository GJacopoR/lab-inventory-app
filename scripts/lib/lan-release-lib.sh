# Funzioni comuni di update, rollback e stato del rilascio in LAN (PR-10d,
# docs/release/lan-install.md §9). Si include dopo scripts/lib/lan-backup-lib.sh.
# Test: scripts/lib/lanRelease.test.mjs (npm run test:scripts). Compatibile con bash 3.2 e 5.
#
# File di rilascio nella cartella di stato (nessun segreto):
#   release.current    versione in esercizio: tag, commit, revisione Alembic, data
#   release.previous   versione precedente dell'ultimo update (serve a lan-rollback.sh):
#                      tag, commit, revisione Alembic, backup preso prima dell'update
#   releases.log       una riga per ogni update e rollback, con esito

# Riesegue lo script da una copia temporanea: update e rollback fanno "git checkout" del
# repository in cui si trovano, e bash legge gli script a pezzi mentre li esegue.
# Uso (in testa allo script): lr_reexec "$@"  ; poi ROOT="${LAN_RELEASE_ROOT}"
lr_reexec() {
  if [ -n "${LAN_RELEASE_REEXEC:-}" ]; then return 0; fi
  local root tmp self
  self="${BASH_SOURCE[1]}"
  root="$(cd "$(dirname "$self")/.." && pwd)"
  tmp="$(mktemp -d "${TMPDIR:-/tmp}/lan-release.XXXXXX")"
  mkdir -p "$tmp/scripts/lib"
  cp "$self" "$tmp/scripts/"
  cp "$root/scripts/lib/lan-backup-lib.sh" "$root/scripts/lib/lan-release-lib.sh" "$tmp/scripts/lib/"
  LAN_RELEASE_REEXEC="$tmp" LAN_RELEASE_ROOT="$root" exec bash "$tmp/scripts/$(basename "$self")" "$@"
}

lr_cleanup_reexec() {
  case "${LAN_RELEASE_REEXEC:-}" in
    */lan-release.*) rm -rf -- "$LAN_RELEASE_REEXEC" ;;
  esac
}

# Imposta KEY=VALUE in un file chiave=valore (lan.conf, release.*), sostituendo la riga
# esistente o aggiungendola; scrittura atomica (file temporaneo + rename), permessi conservati.
lr_conf_set() {
  local file="$1" key="$2" value="$3" tmp
  tmp="$file.tmp.$$"
  if [ -f "$file" ]; then
    awk -v k="$key" -v v="$value" '
      BEGIN { done = 0 }
      index($0, k "=") == 1 { if (!done) { print k "=" v; done = 1 }; next }
      { print }
      END { if (!done) print k "=" v }' "$file" > "$tmp"
    chmod "$(lr_mode "$file")" "$tmp" 2>/dev/null || true
  else
    echo "$key=$value" > "$tmp"
  fi
  mv -- "$tmp" "$file"
}

lr_mode() {
  if stat -c '%a' "$1" >/dev/null 2>&1; then stat -c '%a' "$1"; else stat -f '%Lp' "$1"; fi
}

# Tag di rilascio accettato anche come tag di immagine Docker: lettere, cifre, ".", "_" e "-",
# non all'inizio "." o "-", massimo 128 caratteri.
lr_valid_tag() {
  case "$1" in
    ''|.*|-*) return 1 ;;
    *[!A-Za-z0-9._-]*) return 1 ;;
  esac
  [ "${#1}" -le 128 ]
}

# 0 se il repository non ha modifiche ai file tracciati (i file ignorati, come la cartella di
# stato, e quelli non tracciati non contano).
lr_git_clean() {
  [ -z "$(git -C "$1" status --porcelain --untracked-files=no 2>/dev/null)" ]
}

# Scrive una riga in releases.log (tab come separatore).
lr_log_release() {
  local state="$1"; shift
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  for f in "$@"; do line="$line	$f"; done
  echo "$line" >> "$state/releases.log"
}

# Esporta il commit $2 del repository $1 nella cartella vuota $3 (git archive: solo file
# tracciati, niente cartella di stato, niente file ignorati).
lr_export_tree() {
  mkdir -p "$3"
  git -C "$1" archive --format=tar "$2" | tar -x -C "$3"
}
