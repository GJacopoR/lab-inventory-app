# Funzioni comuni di backup e restore del rilascio in LAN (PR-10c, docs/release/lan-install.md §8).
# Si include con "source" dagli script di backup, restore, stato, installazione e da ./inventory;
# i test stanno in scripts/lib/lanBackup.test.mjs (npm run test:scripts).
#
# Compatibile con bash 3.2 (macOS) e bash 5 (Linux). Nessuna funzione stampa segreti.
#
# Struttura di un backup (una cartella per backup, dentro la cartella dei backup):
#   backup-AAAAMMGGTHHMMSSZ/      data e ora UTC della creazione
#     db.dump                     pg_dump in formato custom (-Fc)
#     uploads.tar.gz              archivio degli upload (creato DOPO il dump)
#     MANIFEST                    chiave=valore: progetto, DB, revisione Alembic, dimensioni, checksum
#     SHA256SUMS                  checksum di db.dump, uploads.tar.gz e MANIFEST
# La cartella dei backup contiene il file marcatore .lan-backups: retention e restore lavorano
# solo in cartelle con il marcatore e solo su sottocartelle con il nome qui sopra.

LB_MARKER=".lan-backups"
LB_NAME_GLOB="backup-[0-9][0-9][0-9][0-9][0-9][0-9][0-9][0-9]T[0-9][0-9][0-9][0-9][0-9][0-9]Z"
LB_FILES="db.dump uploads.tar.gz MANIFEST"

lb_log() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] $*"; }
lb_err() { echo "[$(date '+%Y-%m-%d %H:%M:%S')] ERRORE: $*" >&2; }

# Legge una chiave da un file chiave=valore (lan.conf, MANIFEST). Ultima occorrenza vince.
lb_conf_get() {
  [ -f "$1" ] || return 0
  sed -n "s/^$2=//p" "$1" | tail -n 1
}

# 0 se $1 è un nome di backup valido (solo il nome, senza percorso).
lb_is_backup_name() {
  case "$1" in
    $LB_NAME_GLOB) return 0 ;;
    *) return 1 ;;
  esac
}

lb_is_uint() {
  case "$1" in ''|*[!0-9]*) return 1 ;; *) return 0 ;; esac
}

# Percorso assoluto e fisico di una cartella esistente (senza symlink), o errore.
lb_abs_dir() {
  [ -d "$1" ] || return 1
  (cd -P "$1" 2>/dev/null && pwd -P)
}

lb_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum "$1" | awk '{print $1}'
  else
    shasum -a 256 "$1" | awk '{print $1}'
  fi
}

lb_size() { wc -c < "$1" | tr -d ' '; }

# Prepara la cartella dei backup: la crea (700) con il marcatore se non esiste o è vuota.
# Rifiuta una cartella esistente, non vuota e senza marcatore: potrebbe essere una cartella
# qualunque (o un punto di montaggio vuoto con altri dati) e la retention vi cancellerebbe file.
lb_prepare_dir() {
  local dir="$1"
  [ -n "$dir" ] || { lb_err "cartella dei backup non impostata."; return 1; }
  case "$dir" in /*) ;; *) lb_err "la cartella dei backup deve essere un percorso assoluto: $dir"; return 1 ;; esac
  if [ -d "$dir" ] && [ -f "$dir/$LB_MARKER" ]; then
    return 0
  fi
  if [ -d "$dir" ] && [ -n "$(ls -A "$dir" 2>/dev/null)" ]; then
    lb_err "$dir esiste, non è vuota e non contiene $LB_MARKER: non la uso come cartella dei backup."
    return 1
  fi
  (umask 077 && mkdir -p "$dir") || return 1
  chmod 700 "$dir"
  echo "Cartella dei backup di Lab Inventory (scripts/lan-backup.sh). Non mettere altri file qui." > "$dir/$LB_MARKER"
}

# Controlla che una cartella sia una destinazione di backup già preparata (marcatore presente).
# Per la copia fuori sede il marcatore va creato a mano dopo il montaggio: se il disco o la
# cartella di rete non è montata, il marcatore manca e la copia fallisce invece di riempire il
# disco locale sotto il punto di montaggio.
lb_require_marker() {
  local dir="$1"
  [ -d "$dir" ] || { lb_err "$dir non esiste (disco o cartella di rete non montata?)."; return 1; }
  [ -f "$dir/$LB_MARKER" ] || { lb_err "$dir non contiene $LB_MARKER (non montata o non preparata: vedi lan-install.md §8)."; return 1; }
}

# Risolve l'argomento di un restore o di una verifica in un backup completo dentro una delle
# cartelle ammesse. Accetta "latest", un nome di backup o un percorso. Stampa il percorso
# assoluto. Rifiuta symlink, nomi non conformi e percorsi fuori dalle cartelle dei backup.
# Uso: lb_resolve_backup ARG DIR [DIR...]
lb_resolve_backup() {
  local arg="$1"; shift
  local d abs name parent cand
  if [ "$arg" = "latest" ]; then
    for d in "$@"; do
      [ -n "$d" ] || continue
      abs="$(lb_abs_dir "$d")" || continue
      [ -f "$abs/$LB_MARKER" ] || continue
      cand="$(lb_list_valid "$abs" | head -n 1)"
      if [ -n "$cand" ]; then echo "$abs/$cand"; return 0; fi
    done
    lb_err "nessun backup completo trovato."
    return 1
  fi
  name="$(basename -- "$arg")"
  lb_is_backup_name "$name" || { lb_err "'$arg' non è un backup (nome atteso backup-AAAAMMGGTHHMMSSZ)."; return 1; }
  case "$arg" in
    */*) parent="$(dirname -- "$arg")" ;;
    *) parent="" ;;
  esac
  for d in "$@"; do
    [ -n "$d" ] || continue
    abs="$(lb_abs_dir "$d")" || continue
    [ -f "$abs/$LB_MARKER" ] || continue
    if [ -n "$parent" ]; then
      local pabs
      pabs="$(lb_abs_dir "$parent")" || continue
      [ "$pabs" = "$abs" ] || continue
    fi
    cand="$abs/$name"
    if [ -L "$cand" ]; then lb_err "$cand è un collegamento simbolico: rifiutato."; return 1; fi
    if [ -d "$cand" ]; then
      lb_is_complete "$cand" || { lb_err "$cand è incompleto (mancano MANIFEST o SHA256SUMS)."; return 1; }
      echo "$cand"
      return 0
    fi
  done
  lb_err "'$arg' non è un backup dentro le cartelle dei backup configurate ($*)."
  return 1
}

# --- Restore interrotto a metà ------------------------------------------------------------------
# lan-restore.sh --replace-live scrive questo file nella cartella di stato prima di cancellare il
# database in uso e lo toglie quando database e upload sono di nuovo completi. Se resta (errore, disco
# pieno, Terminale chiuso, corrente mancata) il database può sembrare a posto, con la sua revisione
# Alembic, ma avere righe o file in meno. Chiavi: safety (backup con i dati di prima), oid_before.
LB_RESTORE_MARK=".restore-incomplete"

# OID del database in uso: cambia quando viene cancellato e ricreato, vuoto se non c'è.
# Come lb_restore_incomplete usa la funzione compose() dello script chiamante.
lb_live_oid() {
  compose exec -T db sh -c "psql -U \"\$POSTGRES_USER\" -d postgres -Atc \"SELECT oid FROM pg_database WHERE datname = '\$POSTGRES_DB'\"" | tr -d '\r' | head -n 1
}

# 0 se un restore si è interrotto e il database in uso è quello rimasto a metà (o non c'è, o non si
# può controllare). Con l'OID di prima il restore si era fermato senza toccare nulla.
# Uso: lb_restore_incomplete STATE_DIR
lb_restore_incomplete() {
  local mark="$1/$LB_RESTORE_MARK" oid
  grep -q '^oid_before=' "$mark" 2>/dev/null || return 1
  oid="$(lb_live_oid 2>/dev/null)" || return 0
  [ -z "$oid" ] || [ "$oid" != "$(lb_conf_get "$mark" oid_before)" ]
}

# Dove sono i dati di prima del restore interrotto, da mostrare a chi legge. Uso: lb_restore_note STATE_DIR
lb_restore_note() {
  local safety
  safety="$(lb_conf_get "$1/$LB_RESTORE_MARK" safety)"
  if lb_is_backup_name "$safety"; then echo "I dati di prima sono in $safety."; else echo "Prima il database non c'era: gli upload di allora sono in $safety."; fi
}

# Comando da copiare che cancella il database in uso rimasto incompleto. Uso: lb_drop_live_cmd ROOT STATE_DIR
lb_drop_live_cmd() {
  printf "%q/scripts/lan-compose.sh --state-dir %q exec -T db sh -c 'dropdb -U \"\$POSTGRES_USER\" --force --if-exists \"\$POSTGRES_DB\"'\n" "$1" "$2"
}

lb_is_complete() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ -f "$1/MANIFEST" ] && [ -f "$1/SHA256SUMS" ] \
    && [ -f "$1/db.dump" ] && [ -f "$1/uploads.tar.gz" ]
}

# Elenca i backup completi di una cartella, dal più recente al più vecchio (solo i nomi).
lb_list_valid() {
  local dir="$1" p n
  for p in "$dir"/$LB_NAME_GLOB; do
    [ -e "$p" ] || continue
    n="$(basename -- "$p")"
    if lb_is_complete "$p"; then echo "$n"; fi
  done | sort -r
}

# Selezione della retention. Legge da stdin i nomi dei backup dal più recente al più vecchio e
# stampa quelli DA CANCELLARE. Si tengono: il più recente in assoluto, il più recente di
# ciascuno degli ultimi KEEP_DAILY giorni con backup e il più recente di ciascuna delle ultime
# KEEP_WEEKLY settimane (lunedì-domenica, UTC) con backup. Le settimane coperte dai giornalieri
# contano tra le settimanali (come "restic forget --keep-daily/--keep-weekly").
# Uso: lb_retention_select KEEP_DAILY KEEP_WEEKLY
lb_retention_select() {
  awk -v kd="$1" -v kw="$2" '
    function days(y, m, d) {
      if (m <= 2) { y -= 1; m += 12 }
      return 365 * y + int(y / 4) - int(y / 100) + int(y / 400) + int((153 * (m - 3) + 2) / 5) + d - 1 - 719468
    }
    /^backup-[0-9]{8}T[0-9]{6}Z$/ {
      day = substr($0, 8, 8)
      dn = days(substr(day, 1, 4) + 0, substr(day, 5, 2) + 0, substr(day, 7, 2) + 0)
      week = int((dn + 3) / 7)
      keep = (n == 0)
      n++
      if (!(day in seen_d)) { seen_d[day] = 1; if (nd < kd) { keep = 1; nd++ } }
      if (!(week in seen_w)) { seen_w[week] = 1; if (nw < kw) { keep = 1; nw++ } }
      if (!keep) print $0
    }'
}

# Applica la retention a una cartella di backup. Cancella solo sottocartelle complete con nome
# conforme, figlie dirette della cartella (marcatore obbligatorio), mai il backup più recente né
# PROTETTO: il backup dell'ultimo update, che serve a lan-rollback.sh --restore-backup (audit D35).
# Uso: lb_apply_retention DIR KEEP_DAILY KEEP_WEEKLY [PROTETTO]
lb_apply_retention() {
  local dir kd="$2" kw="$3" protected="${4:-}" name target deleted=0
  lb_is_uint "$kd" && [ "$kd" -ge 1 ] || { lb_err "giornalieri da tenere non validi: '$kd' (minimo 1)."; return 1; }
  lb_is_uint "$kw" || { lb_err "settimanali da tenere non validi: '$kw'."; return 1; }
  dir="$(lb_abs_dir "$1")" || { lb_err "cartella dei backup inesistente: $1"; return 1; }
  [ "$dir" != "/" ] || { lb_err "retention rifiutata sulla radice del disco."; return 1; }
  lb_require_marker "$dir" || return 1
  for name in $(lb_list_valid "$dir" | lb_retention_select "$kd" "$kw"); do
    lb_is_backup_name "$name" || { lb_err "nome inatteso nella retention: $name"; return 1; }
    if [ "$name" = "$protected" ]; then
      lb_log "Retention: conservato $name (backup dell'ultimo update, serve al rollback)."
      continue
    fi
    target="$dir/$name"
    [ -d "$target" ] && [ ! -L "$target" ] || continue
    [ "$(cd -P "$target/.." && pwd -P)" = "$dir" ] || { lb_err "percorso inatteso: $target"; return 1; }
    rm -rf -- "$target"
    deleted=$((deleted + 1))
    lb_log "Retention: rimosso $name"
  done
  lb_log "Retention in $dir: $deleted rimossi, $(lb_list_valid "$dir" | wc -l | tr -d ' ') conservati (giornalieri $kd, settimanali $kw)."
}

# Rimuove le cartelle temporanee rimaste da backup interrotti (.tmp-backup-...). Va chiamata
# solo con il lock preso, quando nessun altro backup può essere in corso.
lb_clean_stale_tmp() {
  local dir="$1" p n
  for p in "$dir"/.tmp-$LB_NAME_GLOB; do
    [ -d "$p" ] && [ ! -L "$p" ] || continue
    n="$(basename -- "$p")"
    rm -rf -- "${dir:?}/$n"
    lb_log "Rimossa cartella temporanea di un backup interrotto: $n"
  done
}

# Lock con mkdir (atomico, portabile, senza flock). Il PID del titolare sta in .lock/pid; un
# lock con un PID non più in esecuzione è considerato abbandonato e viene ripreso.
# Uso: lb_lock_acquire DIR ; lb_lock_release DIR
lb_lock_acquire() {
  local lock="$1/.lock" pid
  if mkdir "$lock" 2>/dev/null; then
    echo "$$" > "$lock/pid"
    return 0
  fi
  pid="$(cat "$lock/pid" 2>/dev/null || true)"
  if lb_is_uint "$pid" && ps -p "$pid" >/dev/null 2>&1; then
    lb_err "un altro backup o restore è in corso (PID $pid, lock $lock)."
    return 1
  fi
  lb_log "Lock abbandonato (PID ${pid:-sconosciuto} non attivo): lo riprendo."
  rm -rf -- "$lock"
  if mkdir "$lock" 2>/dev/null; then
    echo "$$" > "$lock/pid"
    return 0
  fi
  lb_err "impossibile prendere il lock $lock."
  return 1
}

lb_lock_release() {
  local lock="$1/.lock"
  if [ -f "$lock/pid" ] && [ "$(cat "$lock/pid" 2>/dev/null)" = "$$" ]; then
    rm -rf -- "$lock"
  fi
}

# Scrive SHA256SUMS per i file del backup (formato di sha256sum).
lb_write_sums() {
  local dir="$1" f
  : > "$dir/SHA256SUMS"
  for f in $LB_FILES; do
    echo "$(lb_sha256 "$dir/$f")  $f" >> "$dir/SHA256SUMS"
  done
}

# Verifica un backup senza Docker: file presenti e non vuoti, checksum, archivio leggibile,
# coerenza con il MANIFEST. Esito non zero al primo problema.
lb_verify_files() {
  local dir="$1" f expected actual line count manifest_sha
  for f in $LB_FILES SHA256SUMS; do
    [ -f "$dir/$f" ] || { lb_err "$dir: manca $f."; return 1; }
    [ "$(lb_size "$dir/$f")" -gt 0 ] || { lb_err "$dir: $f è vuoto."; return 1; }
  done
  count=0
  while IFS= read -r line; do
    [ -n "$line" ] || continue
    expected="${line%%  *}"
    f="${line#*  }"
    case " $LB_FILES " in *" $f "*) ;; *) lb_err "$dir: voce inattesa in SHA256SUMS: $f"; return 1 ;; esac
    actual="$(lb_sha256 "$dir/$f")"
    [ "$actual" = "$expected" ] || { lb_err "$dir: checksum di $f non corrisponde."; return 1; }
    count=$((count + 1))
  done < "$dir/SHA256SUMS"
  [ "$count" -eq 3 ] || { lb_err "$dir: SHA256SUMS incompleto ($count voci su 3)."; return 1; }
  manifest_sha="$(lb_conf_get "$dir/MANIFEST" db_dump_sha256)"
  [ "$manifest_sha" = "$(lb_sha256 "$dir/db.dump")" ] || { lb_err "$dir: il MANIFEST non corrisponde a db.dump."; return 1; }
  manifest_sha="$(lb_conf_get "$dir/MANIFEST" uploads_sha256)"
  [ "$manifest_sha" = "$(lb_sha256 "$dir/uploads.tar.gz")" ] || { lb_err "$dir: il MANIFEST non corrisponde a uploads.tar.gz."; return 1; }
  head -c 5 "$dir/db.dump" | grep -q '^PGDMP' || { lb_err "$dir: db.dump non è un dump in formato custom."; return 1; }
  tar -tzf "$dir/uploads.tar.gz" >/dev/null 2>&1 || { lb_err "$dir: uploads.tar.gz non è leggibile."; return 1; }
  return 0
}

# Numero di file regolari in un archivio tar.gz (le cartelle finiscono con "/").
lb_tar_file_count() {
  tar -tzf "$1" | grep -v '/$' | grep -c . || true
}

# Nome di database accettato come destinazione di un restore: minuscole, cifre e "_", non uno
# dei database di sistema.
lb_valid_db_name() {
  case "$1" in
    ''|postgres|template0|template1) return 1 ;;
    [a-z_]*) ;;
    *) return 1 ;;
  esac
  case "$1" in *[!a-z0-9_]*) return 1 ;; esac
  [ "${#1}" -le 63 ]
}

# Script sh (da eseguire nel container db con "sh -c SCRIPT sh DBNAME") che stampa
# "tabella righe" per ogni tabella dello schema public, in ordine alfabetico.
lb_db_counts_script() {
  cat <<'EOF'
for t in $(psql -U "$POSTGRES_USER" -d "$1" -Atc "SELECT tablename FROM pg_tables WHERE schemaname = 'public' ORDER BY 1"); do
  printf '%s %s\n' "$t" "$(psql -U "$POSTGRES_USER" -d "$1" -Atc "SELECT count(*) FROM public.\"$t\"")"
done
EOF
}

# Unità systemd del timer di backup. Scrive in OUTDIR tre file:
#   <progetto>-backup.service, <progetto>-backup.timer, <progetto>-backup-failure.service
# Uso: lb_timer_units OUTDIR PROJECT ROOT STATE_DIR SCHEDULE RUN_USER BACKUP_DIR
lb_timer_units() {
  local out="$1" project="$2" root="$3" state="$4" schedule="$5" user="$6" bdir="$7"
  cat > "$out/$project-backup.service" <<EOF
# Generato da scripts/lan-install.sh (PR-10c). Backup notturno di Lab Inventory: DB + upload.
[Unit]
Description=Backup di Lab Inventory ($project): database e upload
Wants=docker.service
After=docker.service
OnFailure=$project-backup-failure.service

[Service]
Type=oneshot
User=$user
ExecStart="$root/scripts/lan-backup.sh" --state-dir "$state"
Nice=10
IOSchedulingClass=idle
EOF
  cat > "$out/$project-backup.timer" <<EOF
# Generato da scripts/lan-install.sh (PR-10c). Orario: LAN_BACKUP_SCHEDULE in lan.conf.
[Unit]
Description=Backup pianificato di Lab Inventory ($project)

[Timer]
OnCalendar=$schedule
Persistent=true
RandomizedDelaySec=5min
Unit=$project-backup.service

[Install]
WantedBy=timers.target
EOF
  cat > "$out/$project-backup-failure.service" <<EOF
# Generato da scripts/lan-install.sh (PR-10c). Avviso quando il backup fallisce.
[Unit]
Description=Avviso: backup di Lab Inventory ($project) FALLITO

[Service]
Type=oneshot
ExecStart=/usr/bin/env logger -p daemon.err -t $project-backup "BACKUP FALLITO per $project: dettagli con journalctl -u $project-backup.service e in $bdir/BACKUP_FAILED. L'ultimo backup valido resta in $bdir."
EOF
}

# --- Età dei backup e pianificazione su macOS (audit D48) ---------------------------------------
lb_os() { echo "${LAN_OS:-$(uname -s)}"; }

# date di un istante (secondi Unix) in ora locale: GNU, poi BSD.
lb_date() { date -d "@$1" "$2" 2>/dev/null || date -r "$1" "$2"; }

# Istante (secondi Unix) del nome di un backup, che è in UTC. Solo aritmetica: uguale su ogni sistema.
lb_backup_epoch() {
  lb_is_backup_name "$1" || { echo 0; return 1; }
  echo "$1" | awk '{
    y = substr($0, 8, 4) + 0; m = substr($0, 12, 2) + 0; d = substr($0, 14, 2) + 0
    if (m <= 2) { y -= 1; m += 12 }
    days = 365 * y + int(y / 4) - int(y / 100) + int(y / 400) + int((153 * (m - 3) + 2) / 5) + d - 1 - 719468
    printf "%d\n", days * 86400 + substr($0, 17, 2) * 3600 + substr($0, 19, 2) * 60 + substr($0, 21, 2)
  }'
}

# 0 se $1 è un orario giornaliero HH:MM.
lb_is_daily_time() {
  case "$1" in [01][0-9]:[0-5][0-9]|2[0-3]:[0-5][0-9]) return 0 ;; *) return 1 ;; esac
}

# Ultimo istante <= NOW in cui il backup era previsto. Uso: lb_last_schedule NOW HH:MM (ora locale)
lb_last_schedule() {
  local now="$1" h m s at
  read -r h m s <<EOF
$(lb_date "$now" '+%H %M %S')
EOF
  at=$((now - 10#$h * 3600 - 10#$m * 60 - 10#$s + 10#${2%%:*} * 3600 + 10#${2##*:} * 60))
  [ "$at" -le "$now" ] || at=$((at - 86400))
  echo "$at"
}

# Ore senza backup oltre le quali avvisare: LAN_BACKUP_ALERT_HOURS di lan.conf, default 36.
lb_alert_hours() {
  local h
  h="$(lb_conf_get "$1" LAN_BACKUP_ALERT_HOURS)"
  lb_is_uint "$h" && [ "$h" -ge 1 ] || h=36
  echo "$h"
}

lb_agent_label() { echo "lab-inventory.$1.backup"; }
lb_agent_file() { echo "${LAN_AGENTS_DIR:-$HOME/Library/LaunchAgents}/$(lb_agent_label "$1").plist"; }

# active | not-loaded (file presente, agente non caricato) | missing
lb_agent_state() {
  if "${LAN_LAUNCHCTL:-launchctl}" print "gui/$(id -u)/$(lb_agent_label "$1")" >/dev/null 2>&1; then echo active
  elif [ -f "$(lb_agent_file "$1")" ]; then echo not-loaded
  else echo missing; fi
}

# Pianificazione del backup di un progetto: active | missing | not-loaded | unsupported (cron o altro).
lb_schedule_state() {
  if [ "$(lb_os)" = Darwin ]; then lb_agent_state "$1"
  elif command -v systemctl >/dev/null 2>&1 && [ -d /run/systemd/system ]; then
    if [ "$(systemctl is-active "$1-backup.timer" 2>/dev/null || true)" = active ]; then echo active; else echo missing; fi
  else echo unsupported; fi
}

lb_xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g' -e 's/"/\&quot;/g'; }

# Agente launchd che esegue lan-backup-watch.sh ogni ora e all'accesso.
# Uso: lb_agent_plist LABEL ROOT STATE_DIR LOG PATH
lb_agent_plist() {
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<!-- Generato da scripts/lan-backup-macos.sh. Backup di Lab Inventory: controllo ogni ora. -->
<plist version="1.0">
<dict>
  <key>Label</key><string>$(lb_xml "$1")</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>$(lb_xml "$2/scripts/lan-backup-watch.sh")</string>
    <string>--state-dir</string>
    <string>$(lb_xml "$3")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(lb_xml "$5")</string>
    <key>LAN_BACKUP_LOG</key><string>$(lb_xml "$4")</string>
  </dict>
  <key>RunAtLoad</key><true/>
  <key>StartInterval</key><integer>3600</integer>
  <key>ProcessType</key><string>Background</string>
  <key>LowPriorityIO</key><true/>
  <key>StandardOutPath</key><string>$(lb_xml "$4")</string>
  <key>StandardErrorPath</key><string>$(lb_xml "$4")</string>
</dict>
</plist>
EOF
}
