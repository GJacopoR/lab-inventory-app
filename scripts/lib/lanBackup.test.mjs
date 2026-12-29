// Test di backup, retention, lock, restore e timer del rilascio LAN (PR-10c, npm run test:scripts).
// Nessun container reale: un "docker" finto nel PATH simula pg_dump, pg_restore e tar e registra
// le chiamate. Tutto avviene in cartelle temporanee.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const LIB = path.join(ROOT, 'scripts/lib/lan-backup-lib.sh');
const BACKUP = path.join(ROOT, 'scripts/lan-backup.sh');
const RESTORE = path.join(ROOT, 'scripts/lan-restore.sh');
const INSTALL = path.join(ROOT, 'scripts/lan-install.sh');
const WATCH = path.join(ROOT, 'scripts/lan-backup-watch.sh');
const MACOS = path.join(ROOT, 'scripts/lan-backup-macos.sh');

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "$*" >> "$FAKE_LOG"
args="$*"
case "$args" in
  info) [ "\${FAKE_DOCKER_DOWN:-0}" = 1 ] && exit 1; exit 0 ;;
  *"ps --status running -q"*) [ "\${FAKE_DB_DOWN:-0}" = 1 ] || echo fakeid ;;
  *'printf "%s" "$POSTGRES_DB"'*) printf inventory ;;
  *"pg_dump -Fc"*) if [ "\${FAKE_FAIL:-}" = pg_dump ]; then echo "pg_dump: errore simulato" >&2; exit 1; fi; printf 'PGDMP-fake-dump-%s' "$RANDOM" ;;
  *"pg_tables"*) printf 'lots 3\\nusers 1\\n' ;;
  *"SELECT version_num"*) echo 012_db_constraints ;;
  *"dropdb"*) touch "$FAKE_LOG.dropped" ;;
  *"to_regclass"*)
    if [ -e "$FAKE_LOG.dropped" ]; then echo "\${FAKE_BACKUP_COUNTERS:-t}"; exit 0; fi
    if [ "\${FAKE_FAIL:-}" = read-counters ]; then echo "psql: errore simulato" >&2; exit 2; fi
    echo "\${FAKE_LIVE_COUNTERS:-t}" ;;
  *"FROM users ORDER BY id"*) if [ -e "$FAKE_LOG.dropped" ]; then echo '1|1700000000.5'; else echo "\${FAKE_LIVE_INSTALLATION-1|1700000000.5}"; fi ;;
  *"SELECT day, last_value FROM lot_code_counters"*)
    if [ -e "$FAKE_LOG.dropped" ]; then printf '%s\n' "\${FAKE_BACKUP_ROWS-2026-12-27|99}"; else printf '2026-12-26|7\n2026-12-27|104\n'; fi ;;
  *"psql"*"-f -"*) cat > "$FAKE_LOG.sql"; if [ "\${FAKE_FAIL:-}" = raise-counters ]; then echo "psql: errore simulato" >&2; exit 3; fi ;;
  *"SELECT 1 FROM pg_database"*) case "$args" in *restore_check_*|*"'restored'"*) ;; *) [ "\${FAKE_LIVE_EXISTS:-1}" = 1 ] && echo 1 ;; esac ;;
  *"pg_restore --list"*) cat >/dev/null; printf ';\\n1; 0 0 TABLE DATA public lots\\n' ;;
  *"tar -xzf - -C /data/uploads"*) cat >/dev/null; echo "\${FAKE_UPLOAD_COUNT:-2}" ;;
  *"tar -C /data/uploads -czf - ."*) tar -C "$FAKE_UPLOADS" -czf - . ;;
  *"pg_restore -U"*) cat >/dev/null; if [ "\${FAKE_FAIL:-}" = pg_restore ]; then echo "pg_restore: errore simulato" >&2; exit 1; fi ;;
  *) : ;;
esac
`;

function sandbox() {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lan-backup-test-')));
  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  const uploads = path.join(dir, 'uploads');
  fs.mkdirSync(bin);
  fs.mkdirSync(state);
  fs.mkdirSync(path.join(uploads, '2026'), { recursive: true });
  fs.writeFileSync(path.join(uploads, '2026', 'a.png'), 'file-a');
  fs.writeFileSync(path.join(uploads, 'b.pdf'), 'file-b');
  fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/usr/bin/env bash\necho "systemctl $*" >> "$FAKE_LOG"\n', { mode: 0o755 });
  fs.writeFileSync(
    path.join(state, 'lan.conf'),
    [
      'COMPOSE_PROJECT_NAME=inventory-lan-unit',
      `LAN_STATE_DIR=${state}`,
      'LAN_SERVER_NAME=unit.invalid',
      `LAN_BACKUP_DIR=${path.join(dir, 'backups')}`,
      'LAN_BACKUP_COPY_DIR=',
      'LAN_BACKUP_SCHEDULE=02:00',
      '',
    ].join('\n'),
  );
  const log = path.join(dir, 'docker.txt');
  fs.writeFileSync(log, '');
  const env = { ...process.env, PATH: `${bin}:${process.env.PATH}`, FAKE_LOG: log, FAKE_UPLOADS: uploads, LAN_STATE_DIR: '' };
  return { dir, state, uploads, backups: path.join(dir, 'backups'), log, env };
}

function run(cmd, args, env, extraEnv = {}) {
  const res = spawnSync(cmd, args, { env: { ...env, ...extraEnv }, encoding: 'utf8' });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

function lib(snippet, env = process.env) {
  return run('bash', ['-c', `set -euo pipefail; . "${LIB}"; ${snippet}`], env);
}

function backupNames(dir) {
  return fs.readdirSync(dir).filter((n) => /^backup-\d{8}T\d{6}Z$/.test(n)).sort();
}

// Backup completo finto (per retention e resolve), con i quattro file attesi.
function fakeBackup(dir, name) {
  const p = path.join(dir, name);
  fs.mkdirSync(p, { recursive: true });
  for (const f of ['db.dump', 'uploads.tar.gz', 'MANIFEST', 'SHA256SUMS']) fs.writeFileSync(path.join(p, f), 'x');
  return p;
}

function name(date, time = '020000') {
  return `backup-${date.replace(/-/g, '')}T${time}Z`;
}

// --- Retention ------------------------------------------------------------------------------
test('retention: 14 giornalieri + 8 settimanali, più recente per giorno e per settimana', () => {
  // 120 giorni consecutivi, due backup al giorno (02:00 e 14:00), dal più recente.
  const names = [];
  const start = Date.UTC(2026, 11, 8);
  for (let i = 0; i < 120; i += 1) {
    const d = new Date(start - i * 86400000).toISOString().slice(0, 10);
    names.push(name(d, '140000'), name(d, '020000'));
  }
  const res = lib(`printf '%s\\n' ${names.join(' ')} | lb_retention_select 14 8`);
  assert.equal(res.code, 0, res.out);
  const deleted = new Set(res.out.trim().split('\n'));
  const kept = names.filter((n) => !deleted.has(n));
  // 14 giorni più recenti (backup delle 14:00) + domeniche più vecchie fino a 8 settimane.
  assert.equal(kept[0], names[0], 'il più recente resta sempre');
  const keptDays = kept.map((n) => n.slice(7, 15));
  assert.deepEqual(keptDays.slice(0, 14), names.filter((_, i) => i % 2 === 0).slice(0, 14).map((n) => n.slice(7, 15)));
  assert.ok(kept.every((n) => n.includes('T140000Z')), 'per ogni giorno si tiene il backup più recente');
  // 8 settimane distinte coperte in tutto; nessun backup più vecchio di 8 settimane.
  const weekOf = (n) => Math.floor((Date.UTC(+n.slice(7, 11), +n.slice(11, 13) - 1, +n.slice(13, 15)) / 86400000 + 3) / 7);
  assert.equal(new Set(kept.map(weekOf)).size, 8);
  // Le settimane già coperte dai 14 giornalieri contano tra le 8 settimanali.
  const weeksInDaily = new Set(kept.slice(0, 14).map(weekOf)).size;
  assert.equal(kept.length, 14 + 8 - weeksInDaily, `conservati ${kept.length}`);
  const oldest = kept.at(-1);
  assert.ok(weekOf(names[0]) - weekOf(oldest) === 7, `il più vecchio è di 7 settimane prima: ${oldest}`);
  assert.equal(deleted.size + kept.length, names.length);
});

test('retention: con un solo backup non cancella nulla; nomi non conformi ignorati', () => {
  assert.equal(lib(`printf '%s\\n' ${name('2026-01-01')} | lb_retention_select 1 0`).out, '');
  const res = lib(`printf '%s\\n' backup-x ${name('2026-01-02')} ../etc ${name('2026-01-01')} | lb_retention_select 1 0`);
  assert.equal(res.out.trim(), name('2026-01-01'));
});

test('retention applicata: cancella solo backup conformi e completi, mai altri file', () => {
  const { backups } = sandbox();
  fs.mkdirSync(backups);
  fs.writeFileSync(path.join(backups, '.lan-backups'), 'm');
  for (let d = 1; d <= 20; d += 1) fakeBackup(backups, name(`2026-03-${String(d).padStart(2, '0')}`));
  fs.writeFileSync(path.join(backups, 'note.txt'), 'non toccare');
  fs.mkdirSync(path.join(backups, 'backup-manuale'));
  fs.mkdirSync(path.join(backups, name('2026-02-01'))); // incompleto: ignorato
  const outside = fakeBackup(path.dirname(backups), name('2026-01-01'));
  fs.symlinkSync(outside, path.join(backups, name('2026-01-02')));
  const res = lib(`lb_apply_retention "${backups}" 14 0`);
  assert.equal(res.code, 0, res.out);
  const left = backupNames(backups);
  assert.ok(left.includes(name('2026-03-20')) && left.includes(name('2026-03-07')));
  assert.ok(!left.includes(name('2026-03-06')) && !left.includes(name('2026-03-01')));
  assert.ok(fs.existsSync(path.join(backups, 'note.txt')));
  assert.ok(fs.existsSync(path.join(backups, 'backup-manuale')));
  assert.ok(fs.existsSync(path.join(backups, name('2026-02-01'))), 'backup incompleto non toccato');
  assert.ok(fs.existsSync(outside), 'destinazione del symlink non toccata');
  assert.ok(fs.lstatSync(path.join(backups, name('2026-01-02'))).isSymbolicLink());
});

test('retention applicata: il backup protetto resta, il resto della selezione non cambia', () => {
  const { backups } = sandbox();
  fs.mkdirSync(backups);
  fs.writeFileSync(path.join(backups, '.lan-backups'), 'm');
  const all = [name('2026-01-05'), name('2026-03-18'), name('2026-03-19', '090000'), name('2026-03-19', '100000'), name('2026-03-20')];
  const apply = (protectedName) => {
    for (const n of all) fakeBackup(backups, n);
    const res = lib(`lb_apply_retention "${backups}" 2 0 ${protectedName}`);
    assert.equal(res.code, 0, res.out);
    return backupNames(backups);
  };
  const kept = [name('2026-03-19', '100000'), name('2026-03-20')];
  assert.deepEqual(apply(''), kept);
  assert.deepEqual(apply(name('2026-03-19', '090000')), [name('2026-03-19', '090000'), ...kept], 'stesso giorno di uno più recente');
  assert.deepEqual(apply(name('2026-01-05')), [name('2026-01-05'), ...kept], 'oltre i giorni conservati');
  assert.deepEqual(apply(name('2026-03-20')), kept);
});

test('retention applicata: rifiutata senza marcatore, sulla radice e con valori non validi', () => {
  const { dir } = sandbox();
  fakeBackup(dir, name('2026-03-01'));
  fakeBackup(dir, name('2026-03-02'));
  assert.notEqual(lib(`lb_apply_retention "${dir}" 1 0`).code, 0);
  assert.equal(backupNames(dir).length, 2);
  assert.notEqual(lib('lb_apply_retention / 1 0').code, 0);
  fs.writeFileSync(path.join(dir, '.lan-backups'), 'm');
  assert.notEqual(lib(`lb_apply_retention "${dir}" 0 0`).code, 0, 'giornalieri 0 rifiutati');
  assert.notEqual(lib(`lb_apply_retention "${dir}" abc 1`).code, 0);
  assert.equal(backupNames(dir).length, 2);
});

test('cartella dei backup: rifiutata se esiste, non è vuota e non ha il marcatore', () => {
  const { dir } = sandbox();
  const res = lib(`lb_prepare_dir "${dir}"`);
  assert.notEqual(res.code, 0);
  assert.match(res.out, /non contiene \.lan-backups/);
  assert.notEqual(lib('lb_prepare_dir relativa/backups').code, 0, 'percorso relativo rifiutato');
  const fresh = path.join(dir, 'nuova');
  assert.equal(lib(`lb_prepare_dir "${fresh}"`).code, 0);
  assert.ok(fs.existsSync(path.join(fresh, '.lan-backups')));
  assert.equal((fs.statSync(fresh).mode & 0o777).toString(8), '700');
});

// --- Percorsi ammessi -----------------------------------------------------------------------
test('restore: accetta solo backup dentro le cartelle dei backup', () => {
  const { dir, backups } = sandbox();
  fs.mkdirSync(backups);
  fs.writeFileSync(path.join(backups, '.lan-backups'), 'm');
  const good = fakeBackup(backups, name('2026-03-01'));
  fakeBackup(backups, name('2026-03-02'));
  const outside = fakeBackup(path.join(dir, 'altrove'), name('2026-03-03'));
  fs.symlinkSync(outside, path.join(backups, name('2026-03-04')));
  assert.equal(lib(`lb_resolve_backup ${name('2026-03-01')} "${backups}"`).out.trim(), good);
  assert.equal(lib(`lb_resolve_backup "${good}" "${backups}"`).out.trim(), good);
  assert.equal(lib(`lb_resolve_backup latest "${backups}"`).out.trim(), path.join(backups, name('2026-03-02')));
  for (const bad of [outside, '/etc', '../etc/passwd', `${backups}/../altrove/${name('2026-03-03')}`, 'backup-xyz', name('2026-03-04')]) {
    const res = lib(`lb_resolve_backup "${bad}" "${backups}"`);
    assert.notEqual(res.code, 0, `${bad} accettato: ${res.out}`);
  }
  // Cartella senza marcatore: nessun backup risolto, neanche "latest".
  assert.notEqual(lib(`lb_resolve_backup latest "${path.join(dir, 'altrove')}"`).code, 0);
});

// --- Lock ---------------------------------------------------------------------------------
test('lock: rifiutato se il titolare è attivo, ripreso se abbandonato', () => {
  const { dir } = sandbox();
  fs.mkdirSync(path.join(dir, '.lock'));
  fs.writeFileSync(path.join(dir, '.lock', 'pid'), String(process.pid));
  const busy = lib(`lb_lock_acquire "${dir}"`);
  assert.notEqual(busy.code, 0);
  assert.match(busy.out, /in corso/);
  fs.writeFileSync(path.join(dir, '.lock', 'pid'), '999999');
  const stale = lib(`lb_lock_acquire "${dir}" && cat "${dir}/.lock/pid" && lb_lock_release "${dir}" && test ! -e "${dir}/.lock" && echo rilasciato`);
  assert.equal(stale.code, 0, stale.out);
  assert.match(stale.out, /abbandonato[\s\S]*rilasciato/);
});

// --- lan-backup.sh ------------------------------------------------------------------------
test('backup: crea backup completo con manifest e checksum, scrittura atomica', () => {
  const sb = sandbox();
  const res = run(BACKUP, ['--state-dir', sb.state], sb.env);
  assert.equal(res.code, 0, res.out);
  const [b] = backupNames(sb.backups);
  assert.ok(b, res.out);
  const dir = path.join(sb.backups, b);
  assert.deepEqual(fs.readdirSync(dir).sort(), ['MANIFEST', 'SHA256SUMS', 'db.dump', 'uploads.tar.gz']);
  const manifest = fs.readFileSync(path.join(dir, 'MANIFEST'), 'utf8');
  for (const key of ['project=inventory-lan-unit', 'database=inventory', 'alembic_revision=012_db_constraints', 'uploads_files=2', 'order=db_then_uploads', 'db_dump_sha256=', 'uploads_sha256=']) {
    assert.ok(manifest.includes(key), `manca ${key}`);
  }
  for (const f of fs.readdirSync(dir)) assert.equal((fs.statSync(path.join(dir, f)).mode & 0o777).toString(8), '600', f);
  assert.equal((fs.statSync(dir).mode & 0o777).toString(8), '700');
  assert.deepEqual(fs.readdirSync(sb.backups).filter((n) => n.startsWith('.tmp-')), []);
  assert.equal(fs.readFileSync(path.join(sb.backups, 'LAST_SUCCESS'), 'utf8').trim(), b);
  // Ordine: dump del DB prima dell'archivio degli upload.
  const log = fs.readFileSync(sb.log, 'utf8');
  assert.ok(log.indexOf('pg_dump -Fc') < log.indexOf('tar -C /data/uploads'), 'DB prima degli upload');
  assert.ok(!/PASSWORD/i.test(res.out), 'nessun riferimento a password nell’output');
  // Verifica successiva e manomissione.
  assert.equal(run(BACKUP, ['--state-dir', sb.state, '--verify', b], sb.env).code, 0);
  fs.appendFileSync(path.join(dir, 'db.dump'), 'manomesso');
  const tampered = run(BACKUP, ['--state-dir', sb.state, '--verify', b], sb.env);
  assert.notEqual(tampered.code, 0);
  assert.match(tampered.out, /checksum di db\.dump/);
});

test('backup: un secondo backup con il lock preso viene rifiutato', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  fs.mkdirSync(path.join(sb.backups, '.lock'));
  fs.writeFileSync(path.join(sb.backups, '.lock', 'pid'), String(process.pid));
  const res = run(BACKUP, ['--state-dir', sb.state], sb.env);
  assert.notEqual(res.code, 0);
  assert.match(res.out, /in corso/);
  assert.equal(backupNames(sb.backups).length, 1);
  assert.ok(fs.existsSync(path.join(sb.backups, '.lock')), 'il lock altrui non viene rimosso');
});

test('backup: pg_dump fallito → esito non zero, nessun backup parziale, BACKUP_FAILED scritto', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const before = backupNames(sb.backups);
  const res = run(BACKUP, ['--state-dir', sb.state], sb.env, { FAKE_FAIL: 'pg_dump' });
  assert.notEqual(res.code, 0);
  assert.deepEqual(backupNames(sb.backups), before);
  assert.deepEqual(fs.readdirSync(sb.backups).filter((n) => n.startsWith('.tmp-') || n === '.lock'), []);
  const failed = fs.readFileSync(path.join(sb.backups, 'BACKUP_FAILED'), 'utf8');
  assert.match(failed, /Passo: pg_dump/);
  // Il backup successivo riuscito cancella l'avviso.
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  assert.ok(!fs.existsSync(path.join(sb.backups, 'BACKUP_FAILED')));
});

test('backup: container db fermo → errore chiaro', () => {
  const sb = sandbox();
  const res = run(BACKUP, ['--state-dir', sb.state], sb.env, { FAKE_DB_DOWN: '1' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /non è in esecuzione/);
});

test('backup: copia fuori sede solo verso una cartella preparata (montata) e verificata', () => {
  const sb = sandbox();
  const copy = path.join(sb.dir, 'nas');
  fs.mkdirSync(copy);
  const res = run(BACKUP, ['--state-dir', sb.state, '--copy-dir', copy], sb.env);
  assert.notEqual(res.code, 0, 'senza marcatore la copia fallisce');
  assert.equal(backupNames(sb.backups).length, 1, 'il backup locale resta');
  assert.match(fs.readFileSync(path.join(sb.backups, 'BACKUP_FAILED'), 'utf8'), /completo e verificato/);
  assert.deepEqual(fs.readdirSync(copy), []);
  fs.writeFileSync(path.join(copy, '.lan-backups'), 'm');
  const ok = run(BACKUP, ['--state-dir', sb.state, '--copy-dir', copy], sb.env);
  assert.equal(ok.code, 0, ok.out);
  const last = fs.readFileSync(path.join(sb.backups, 'LAST_SUCCESS'), 'utf8').trim();
  assert.deepEqual(backupNames(copy), [last]);
  assert.equal(run(BACKUP, ['--state-dir', sb.state, '--copy-dir', copy, '--verify', path.join(copy, last)], sb.env).code, 0);
});

test('backup: quello indicato in release.previous resta, in locale e nella copia fuori sede (D35)', () => {
  const sb = sandbox();
  const copy = path.join(sb.dir, 'nas');
  fs.mkdirSync(copy);
  fs.writeFileSync(path.join(copy, '.lan-backups'), 'm');
  const backup = () => {
    const res = run(BACKUP, ['--state-dir', sb.state, '--copy-dir', copy, '--keep-weekly', '0'], sb.env);
    assert.equal(res.code, 0, res.out);
    return fs.readFileSync(path.join(sb.backups, 'LAST_SUCCESS'), 'utf8').trim();
  };
  const byHand = backup();
  const update = backup();
  assert.deepEqual([backupNames(sb.backups), backupNames(copy)], [[update], [update]], `${byHand}: sostituito da quello dell’update`);
  fs.writeFileSync(path.join(sb.state, 'release.previous'), `tag=v1\nbackup=${update}\n`);
  backup();
  const last = backup();
  assert.deepEqual([backupNames(sb.backups), backupNames(copy)], [[update, last], [update, last]]);
  // Un nuovo update indica il suo backup: il precedente torna cancellabile.
  fs.writeFileSync(path.join(sb.state, 'release.previous'), `tag=v2\nbackup=${last}\n`);
  const next = backup();
  assert.deepEqual([backupNames(sb.backups), backupNames(copy)], [[last, next], [last, next]]);
});

// --- lan-restore.sh -----------------------------------------------------------------------
test('restore: modalità obbligatoria; DB in uso, nomi non validi e percorsi esterni rifiutati', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const [b] = backupNames(sb.backups);
  const cases = [
    [[b], /modalità/],
    [[b, '--target-db', 'inventory'], /database in uso/],
    [[b, '--target-db', 'postgres'], /non valido/],
    [[b, '--target-db', 'Bad-Name'], /non valido/],
    [[b, '--check', '--replace-live'], /una sola modalità/],
    [['/etc', '--check'], /non è un backup/],
    [[path.join(sb.dir, b), '--check'], /non è un backup dentro/],
    [[b, '--check', '--uploads-dir', sb.dir], /solo con --target-db/],
  ];
  fs.mkdirSync(path.join(sb.dir, b));
  for (const [args, re] of cases) {
    const res = run(RESTORE, ['--state-dir', sb.state, ...args], sb.env);
    assert.notEqual(res.code, 0, `${args.join(' ')} accettato`);
    assert.match(res.out, re, args.join(' '));
  }
  const log = fs.readFileSync(sb.log, 'utf8');
  assert.ok(!/dropdb|createdb/.test(log), 'nessun DB creato o cancellato nei casi rifiutati');
});

test('restore --check: database temporaneo creato, confrontato e cancellato; DB in uso intatto', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  fs.writeFileSync(sb.log, '');
  const res = run(RESTORE, ['--state-dir', sb.state, 'latest', '--check'], sb.env);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /PROVA DI RESTORE OK/);
  const log = fs.readFileSync(sb.log, 'utf8');
  assert.match(log, /createdb[^\n]*restore_check_\d+/);
  assert.match(log, /dropdb[^\n]*restore_check_\d+/);
  assert.ok(!/dropdb[^\n]* inventory\b/.test(log), 'il DB in uso non viene cancellato');
  assert.ok(!/ stop /.test(log), 'backend e web non vengono fermati');
  assert.match(fs.readFileSync(path.join(sb.backups, 'LAST_RESTORE_CHECK'), 'utf8'), /OK backup-/);
});

test('restore --replace-live: backup di sicurezza PRIMA della cancellazione del DB', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const [b] = backupNames(sb.backups);
  fs.writeFileSync(sb.log, '');
  const res = run(RESTORE, ['--state-dir', sb.state, b, '--replace-live'], sb.env);
  assert.equal(res.code, 0, res.out);
  const log = fs.readFileSync(sb.log, 'utf8');
  const dump = log.indexOf('pg_dump -Fc');
  const drop = log.indexOf('dropdb');
  assert.ok(dump >= 0 && drop > dump, 'pg_dump di sicurezza prima di dropdb');
  assert.ok(log.indexOf(' stop backend web') < drop, 'backend e web fermati prima');
  assert.equal(backupNames(sb.backups).length, 2, 'backup di sicurezza presente');
  assert.match(res.out, /RESTORE COMPLETATO/);
});

test('restore --replace-live: se il backup di sicurezza fallisce non si tocca nulla', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const [b] = backupNames(sb.backups);
  fs.writeFileSync(sb.log, '');
  const res = run(RESTORE, ['--state-dir', sb.state, b, '--replace-live'], sb.env, { FAKE_FAIL: 'pg_dump' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /restore annullato/);
  const log = fs.readFileSync(sb.log, 'utf8');
  assert.ok(!/dropdb|createdb| stop /.test(log), log);
});

test('restore --replace-live con DB in uso assente: salva gli upload attuali prima', () => {
  const sb = sandbox();
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const [b] = backupNames(sb.backups);
  const res = run(RESTORE, ['--state-dir', sb.state, b, '--replace-live'], sb.env, { FAKE_LIVE_EXISTS: '0' });
  assert.equal(res.code, 0, res.out);
  const safety = fs.readdirSync(sb.backups).filter((n) => /^safety-uploads-\d{8}T\d{6}Z\.tar\.gz$/.test(n));
  assert.equal(safety.length, 1);
  assert.equal(backupNames(sb.backups).length, 1, 'nessun nuovo backup completo (DB assente)');
});

// Codici lotto (D61): le preparazioni fatte dopo il backup hanno etichette già stampate.
function restoreLive(extraEnv = {}, sb = sandbox()) {
  assert.equal(run(BACKUP, ['--state-dir', sb.state], sb.env).code, 0);
  const [b] = backupNames(sb.backups);
  fs.writeFileSync(sb.log, '');
  for (const f of ['dropped', 'sql']) fs.rmSync(`${sb.log}.${f}`, { force: true });
  const res = run(RESTORE, ['--state-dir', sb.state, b, '--replace-live'], sb.env, extraEnv);
  const sqlFile = `${sb.log}.sql`;
  return { ...res, backup: b, log: fs.readFileSync(sb.log, 'utf8'), sql: fs.existsSync(sqlFile) ? fs.readFileSync(sqlFile, 'utf8') : '' };
}

test('restore --replace-live: la numerazione dei codici lotto non torna indietro', () => {
  const res = restoreLive();
  assert.equal(res.code, 0, res.out);
  // Contatori letti a backend fermo e prima della cancellazione, riscritti prima del riavvio.
  const order = [' stop backend web', 'SELECT day, last_value FROM lot_code_counters', 'dropdb', 'pg_restore -U', '-f -', ' up -d --wait'];
  const at = order.map((s) => res.log.indexOf(s));
  assert.ok(at.every((p, i) => p >= 0 && (i === 0 || p > at[i - 1])), JSON.stringify(at));
  assert.match(res.sql, /VALUES \('2026-12-26', 7\), \('2026-12-27', 104\)/);
  assert.match(res.sql, /last_value = GREATEST\(lot_code_counters\.last_value, EXCLUDED\.last_value\)/);
  assert.match(res.out, /la numerazione prosegue da dove era arrivata/);
});

test('restore --replace-live: ultimi codici lotto sconosciuti → margine di 50 dichiarato', () => {
  const cases = {
    'DB in uso assente (server perso)': { FAKE_LIVE_EXISTS: '0' },
    'server appena reinstallato: il DB in uso è di un\'altra installazione': { FAKE_LIVE_INSTALLATION: '1|1790000000.25' },
    'server appena reinstallato, ancora senza utenti': { FAKE_LIVE_INSTALLATION: '' },
    'DB in uso senza contatori': { FAKE_LIVE_COUNTERS: 'f' },
    'contatori del DB in uso non leggibili': { FAKE_FAIL: 'read-counters' },
    'stessa installazione ma più vecchia del backup: manca un giorno': { FAKE_BACKUP_ROWS: '2026-12-27|99\n2026-12-28|5' },
    'stessa installazione ma più vecchia del backup: valore più alto': { FAKE_BACKUP_ROWS: '2026-12-26|10\n2026-12-27|99' },
  };
  for (const [label, env] of Object.entries(cases)) {
    const res = restoreLive(env);
    assert.equal(res.code, 0, `${label}: ${res.out}`);
    // Dal giorno del backup (meno le registrazioni a posteriori) a domani, sopra i valori del backup.
    assert.ok(res.sql.includes(`DATE '${res.backup.slice(7, 15)}' - t.today`), label);
    assert.match(res.sql, /SELECT t\.today \+ n, 50 /, label);
    assert.match(res.sql, /last_value = lot_code_counters\.last_value \+ 50;/, label);
    assert.match(res.out, /non si possono sapere[\s\S]*salta avanti di 50/, label);
    assert.match(res.out, /RESTORE COMPLETATO/, label);
  }
});

test('restore --replace-live: backup senza contatori → nulla da scrivere, avviso', () => {
  const res = restoreLive({ FAKE_BACKUP_COUNTERS: 'f' });
  assert.equal(res.code, 0, res.out);
  assert.equal(res.sql, '');
  assert.match(res.out, /versione senza numerazione automatica[\s\S]*riparte da 01/);
});

test('restore --replace-live: contatori non aggiornati → restore completo, servizi riavviati, errore alla fine', () => {
  const sb = sandbox();
  const res = restoreLive({ FAKE_FAIL: 'raise-counters' }, sb);
  assert.equal(res.code, 0, res.out);
  assert.match(res.log, / up -d --wait .*backend web/);
  assert.match(res.out, /RESTORE COMPLETATO/);
  assert.match(res.out, /ERRORE: la numerazione dei codici lotto NON è stata riportata avanti/);
  assert.match(res.out, new RegExp(`ripeti il restore: scripts/lan-restore\\.sh --state-dir \\S+ ${res.backup} --replace-live`));
  assert.doesNotMatch(res.out, /restore interrotto|prosegue da dove era arrivata/);
  // Ripetuto: il DB in uso ora ha i contatori vecchi del backup, quindi vale il margine.
  const again = restoreLive({}, sb);
  assert.equal(again.code, 0, again.out);
  assert.match(again.sql, /last_value \+ 50;/);
  assert.match(restoreLive({}, sb).sql, /GREATEST/, 'dopo un restore riuscito si torna ai contatori veri');
});

test('restore --replace-live interrotto a metà: il successivo non si fida dei contatori del DB incompleto', () => {
  const sb = sandbox();
  const broken = restoreLive({ FAKE_FAIL: 'pg_restore' }, sb);
  assert.notEqual(broken.code, 0);
  assert.match(broken.out, /restore interrotto/);
  const retry = (env = {}) => {
    fs.rmSync(`${sb.log}.sql`, { force: true });
    fs.rmSync(`${sb.log}.dropped`, { force: true });
    const res = run(RESTORE, ['--state-dir', sb.state, broken.backup, '--replace-live'], sb.env, env);
    return { ...res, sql: fs.existsSync(`${sb.log}.sql`) ? fs.readFileSync(`${sb.log}.sql`, 'utf8') : '' };
  };
  // Con il DB incompleto ancora al suo posto il restore può anche rifiutarsi: mai contatori presi da lì.
  const again = retry();
  assert.doesNotMatch(again.sql, /GREATEST/);
  if (again.code === 0) assert.match(again.sql, /last_value \+ 50;/);
  else assert.match(retry({ FAKE_LIVE_EXISTS: '0' }).sql, /last_value \+ 50;/);
});

// --- Timer systemd ------------------------------------------------------------------------
test('timer: installazione idempotente e rimozione delle sole unità del progetto', () => {
  const sb = sandbox();
  const units = path.join(sb.dir, 'systemd');
  fs.mkdirSync(units);
  fs.writeFileSync(path.join(units, 'altro.service'), 'non toccare');
  const env = { ...sb.env, LAN_SYSTEMCTL: path.join(sb.dir, 'bin', 'systemctl') };
  const args = ['--state-dir', sb.state, '--systemd-dir', units, '--backup-user', 'operatore'];
  const first = run(INSTALL, [...args, '--install-backup-timer'], env);
  assert.equal(first.code, 0, first.out);
  const svc = fs.readFileSync(path.join(units, 'inventory-lan-unit-backup.service'), 'utf8');
  assert.match(svc, /OnFailure=inventory-lan-unit-backup-failure\.service/);
  assert.match(svc, /User=operatore/);
  assert.ok(svc.includes(`ExecStart="${path.join(ROOT, 'scripts/lan-backup.sh')}" --state-dir "${sb.state}"`));
  const timer = fs.readFileSync(path.join(units, 'inventory-lan-unit-backup.timer'), 'utf8');
  assert.match(timer, /OnCalendar=02:00/);
  assert.match(timer, /Persistent=true/);
  const failure = fs.readFileSync(path.join(units, 'inventory-lan-unit-backup-failure.service'), 'utf8');
  assert.match(failure, /logger -p daemon\.err[^\n]*BACKUP FALLITO/);
  const second = run(INSTALL, [...args, '--install-backup-timer'], env);
  assert.equal(second.code, 0);
  assert.match(second.out, /già aggiornate/);
  const log = fs.readFileSync(sb.log, 'utf8');
  assert.equal((log.match(/daemon-reload/g) || []).length, 1, 'daemon-reload solo quando cambia qualcosa');
  assert.equal((log.match(/enable --now inventory-lan-unit-backup\.timer/g) || []).length, 2);
  const removed = run(INSTALL, [...args, '--remove-backup-timer'], env);
  assert.equal(removed.code, 0, removed.out);
  assert.deepEqual(fs.readdirSync(units), ['altro.service']);
  assert.match(run(INSTALL, [...args, '--remove-backup-timer'], env).out, /Nessun timer/);
});

test('timer: rifiutato senza lan.conf e con orario non valido', () => {
  const sb = sandbox();
  const units = path.join(sb.dir, 'systemd');
  fs.mkdirSync(units);
  const env = { ...sb.env, LAN_SYSTEMCTL: path.join(sb.dir, 'bin', 'systemctl') };
  const noConf = run(INSTALL, ['--state-dir', path.join(sb.dir, 'vuota'), '--systemd-dir', units, '--install-backup-timer'], env);
  assert.notEqual(noConf.code, 0);
  fs.appendFileSync(path.join(sb.state, 'lan.conf'), 'LAN_BACKUP_SCHEDULE=02:00; rm\n');
  const bad = run(INSTALL, ['--state-dir', sb.state, '--systemd-dir', units, '--install-backup-timer'], env);
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /non valido/);
  assert.deepEqual(fs.readdirSync(units), []);
});

// --- Backup pianificato su macOS (D48): controllo orario, avvisi, agente launchd --------------
// launchctl e osascript finti: nessun agente reale, nessuna notifica. Ora locale fissa (Europe/Rome).
function macSandbox(conf = '') {
  const sb = sandbox();
  const agents = path.join(sb.dir, 'LaunchAgents');
  const loaded = path.join(sb.dir, 'loaded');
  const alerts = path.join(sb.dir, 'alerts.txt');
  fs.writeFileSync(alerts, '');
  fs.writeFileSync(path.join(sb.dir, 'bin', 'launchctl'), `#!/usr/bin/env bash
echo "launchctl $*" >> "$FAKE_LOG"
case "$1" in
  print) [ -f "${loaded}" ] || exit 113; echo "	last exit code = 0" ;;
  bootstrap) [ "\${FAKE_BOOTSTRAP_FAIL:-0}" = 1 ] && exit 5; touch "${loaded}" ;;
  bootout) [ -f "${loaded}" ] || exit 3; rm -f "${loaded}" ;;
esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(sb.dir, 'bin', 'osascript'), `#!/usr/bin/env bash
kind=notifica; grep -q 'display alert' && kind=avviso
echo "$kind | $3" >> "${alerts}"
`, { mode: 0o755 });
  fs.appendFileSync(path.join(sb.state, 'lan.conf'), conf);
  Object.assign(sb.env, {
    LAN_OS: 'Darwin', LAN_AGENTS_DIR: agents, LAN_LAUNCHCTL: path.join(sb.dir, 'bin/launchctl'),
    LAN_OSASCRIPT: path.join(sb.dir, 'bin/osascript'), LAN_BACKUP_DOCKER_WAIT_S: '0', TZ: 'Europe/Rome',
  });
  return {
    ...sb, agents,
    alerts: () => fs.readFileSync(alerts, 'utf8').trim().split('\n').filter(Boolean),
    watch: (now, extra = {}) => run(WATCH, ['--state-dir', sb.state], sb.env, { ...(now ? { LAN_NOW: String(Date.parse(now) / 1000) } : {}), ...extra }),
    mac: (...args) => run(MACOS, ['--state-dir', sb.state, ...args], sb.env),
    // Backup completo finto, con la data voluta nel nome.
    addBackup: (name) => {
      const d = path.join(sb.backups, name);
      fs.mkdirSync(d, { recursive: true });
      fs.writeFileSync(path.join(sb.backups, '.lan-backups'), '');
      for (const f of ['MANIFEST', 'SHA256SUMS', 'db.dump', 'uploads.tar.gz']) fs.writeFileSync(path.join(d, f), 'x');
    },
  };
}

test('età dei backup e ultimo orario previsto (anno bisestile, ora solare e legale)', () => {
  for (const [name, iso] of [['backup-20261215T015322Z', '2026-12-15T01:53:22Z'], ['backup-20280229T235959Z', '2028-02-29T23:59:59Z'], ['backup-20270101T000000Z', '2027-01-01T00:00:00Z']]) {
    assert.equal(lib(`lb_backup_epoch ${name}`).out.trim(), String(Date.parse(iso) / 1000), name);
  }
  const env = { ...process.env, TZ: 'Europe/Rome' };
  const last = (iso, at) => new Date(Number(lib(`lb_last_schedule ${Date.parse(iso) / 1000} ${at}`, env).out) * 1000).toISOString();
  assert.equal(last('2026-12-27T08:00:00+01:00', '02:00'), '2026-12-27T01:00:00.000Z');
  assert.equal(last('2026-12-27T01:59:59+01:00', '02:00'), '2026-12-26T01:00:00.000Z');
  assert.equal(last('2026-07-10T08:09:08+02:00', '08:09'), '2026-07-10T06:09:00.000Z');
  for (const bad of ['24:00', '2:00', 'Mon..Sat 23:30', '02:60', '']) assert.notEqual(lib(`lb_is_daily_time "${bad}"`).code, 0, bad);
});

test('controllo orario: fa il backup mancante una sola volta, poi non scrive nulla', () => {
  const sb = macSandbox();
  const first = sb.watch();
  assert.equal(first.code, 0, first.out);
  assert.match(first.out, /non ancora fatto \(ultimo: nessuno\)/);
  assert.equal(backupNames(sb.backups).length, 1);
  assert.deepEqual([sb.watch().out, sb.watch().code], ['', 0]);
  assert.equal(backupNames(sb.backups).length, 1);
  assert.deepEqual(sb.alerts(), []);
});

test('controllo orario: recupera il backup saltato solo dopo l\'orario previsto', () => {
  const sb = macSandbox();
  sb.addBackup('backup-20261226T010500Z'); // 02:05 del 26 a Roma
  assert.equal(sb.watch('2026-12-27T01:30:00+01:00').out, '', 'prima delle 02:00 il backup del 26 basta');
  assert.equal(backupNames(sb.backups).length, 1);
  // Mac acceso alle 09:00: il backup delle 02:00 è saltato e parte adesso.
  const r = sb.watch('2026-12-27T09:00:00+01:00');
  assert.match(r.out, /previsto alle 02:00 non ancora fatto \(ultimo: backup-20261226T010500Z\): lo eseguo/);
  assert.equal(backupNames(sb.backups).length, 2);
});

test('avviso: backup fallito → notifica, al massimo una ogni 12 ore', () => {
  const sb = macSandbox();
  sb.addBackup('backup-20261226T010500Z');
  const at = (t) => sb.watch(t, { FAKE_FAIL: 'pg_dump' });
  const first = at('2026-12-27T09:00:00+01:00');
  assert.equal(first.code, 1);
  assert.equal(sb.alerts().length, 1);
  assert.match(sb.alerts()[0], /^notifica \| Il backup non è completo: errore al passo: pg_dump/);
  assert.match(sb.alerts()[0], /L'ultimo backup riuscito è del 26\/12\/2026 alle 02:05/);
  assert.equal(at('2026-12-27T10:00:00+01:00').code, 1);
  assert.equal(sb.alerts().length, 1, 'stesso avviso non ripetuto dopo un\'ora');
});

test('avviso: nessun backup da più di 36 ore → finestra che resta, con il motivo; soglia da lan.conf', () => {
  const sb = macSandbox();
  sb.addBackup('backup-20261225T140000Z');
  const down = { FAKE_DOCKER_DOWN: '1' };
  assert.equal(sb.watch('2026-12-27T02:30:00+01:00', down).code, 1); // 35,5 ore: solo notifica
  assert.equal(sb.watch('2026-12-27T04:00:00+01:00', down).code, 1); // 37 ore
  assert.equal(sb.watch('2026-12-27T05:00:00+01:00', down).code, 1);
  assert.equal(sb.watch('2026-12-27T16:30:00+01:00', down).code, 1); // 12 ore dopo il primo avviso
  assert.deepEqual(sb.alerts().map((a) => a.split(' | ')[0]), ['notifica', 'avviso', 'avviso']);
  assert.match(sb.alerts()[1], /Nessun backup riuscito nelle ultime 36 ore\..*Motivo: Docker non risponde/);
  // Tornato a posto: l'avviso si azzera.
  assert.equal(sb.watch().code, 0);
  assert.equal(fs.existsSync(path.join(sb.state, 'backup-watch.state')), false);

  const early = macSandbox('LAN_BACKUP_ALERT_HOURS=20\n');
  early.addBackup('backup-20261226T010500Z');
  early.watch('2026-12-27T02:30:00+01:00', down);
  assert.match(early.alerts()[0], /^avviso \| Nessun backup riuscito nelle ultime 20 ore/);
  const none = macSandbox();
  none.watch(null, down);
  assert.match(none.alerts()[0], /^avviso \| .*Non esiste nessun backup/);
});

test('avviso: copia esterna fallita → il backup locale vale, ma si continua ad avvisare', () => {
  const sb = macSandbox();
  fs.appendFileSync(path.join(sb.state, 'lan.conf'), `LAN_BACKUP_COPY_DIR=${path.join(sb.dir, 'non-montata')}\n`);
  assert.equal(sb.watch().code, 1);
  assert.equal(backupNames(sb.backups).length, 1);
  assert.match(sb.alerts()[0], /copia fuori sede.*Il backup locale è valido/);
  assert.equal(sb.watch().code, 1, 'non torna silenzioso all\'ora dopo');
  assert.equal(backupNames(sb.backups).length, 1, 'il backup locale non si ripete');
});

test('controllo orario: con un altro backup in corso aspetta, senza avvisi', () => {
  const sb = macSandbox();
  fs.mkdirSync(path.join(sb.backups, '.lock'), { recursive: true });
  fs.writeFileSync(path.join(sb.backups, '.lan-backups'), '');
  fs.writeFileSync(path.join(sb.backups, '.lock/pid'), String(process.pid));
  const r = sb.watch();
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /in corso/);
  assert.deepEqual(sb.alerts(), []);
});

test('agente macOS: plan (anche senza argomenti) non scrive e non carica nulla', () => {
  const sb = macSandbox();
  for (const args of [[], ['plan']]) {
    const r = sb.mac(...args);
    assert.equal(r.code, 0, r.out);
    assert.match(r.out, /PIANO \(nessuna modifica\)/);
    assert.match(r.out, /agente\s+lab-inventory\.inventory-lan-unit\.backup: non installato/);
    assert.match(r.out, /<key>StartInterval<\/key><integer>3600<\/integer>/);
  }
  assert.equal(fs.existsSync(sb.agents), false);
  assert.doesNotMatch(fs.readFileSync(sb.log, 'utf8'), /launchctl (bootstrap|bootout|enable|load)/);
  assert.deepEqual(fs.readdirSync(sb.state), ['lan.conf']);
});

test('agente macOS: install idempotente, plist valido, remove lascia i backup', () => {
  const sb = macSandbox();
  sb.addBackup('backup-20261226T010500Z');
  assert.equal(sb.mac('install').code, 0);
  const file = path.join(sb.agents, 'lab-inventory.inventory-lan-unit.backup.plist');
  const plist = fs.readFileSync(file, 'utf8');
  assert.ok(plist.includes(`<string>${WATCH}</string>`) && plist.includes(`<string>${sb.state}</string>`));
  assert.ok(plist.includes(`<key>PATH</key><string>${path.join(sb.dir, 'bin')}:`), 'cartella di docker nel PATH');
  assert.match(plist, /<key>RunAtLoad<\/key><true\/>/);
  assert.match(sb.mac('install').out, /già installato e aggiornato/);
  const boots = () => (fs.readFileSync(sb.log, 'utf8').match(/launchctl bootstrap/g) || []).length;
  assert.equal(boots(), 1);
  assert.match(sb.mac('status').out, /agente\s+\S+: attivo[\s\S]*ultimo esito\s+0[\s\S]*ultimo backup\s+backup-20261226T010500Z/);
  assert.equal(sb.mac('remove').code, 0);
  assert.equal(fs.existsSync(file), false);
  assert.deepEqual(backupNames(sb.backups), ['backup-20261226T010500Z']);
  assert.match(sb.mac('remove').out, /Nessun agente/);
});

test('agente macOS: rifiutato su Linux, senza installazione e con un orario non giornaliero', () => {
  const sb = macSandbox();
  assert.match(run(MACOS, ['--state-dir', sb.state, 'install'], sb.env, { LAN_OS: 'Linux' }).out, /solo su macOS/);
  assert.match(run(MACOS, ['--state-dir', path.join(sb.dir, 'vuota'), 'install'], sb.env).out, /non trovato/);
  fs.appendFileSync(path.join(sb.state, 'lan.conf'), 'LAN_BACKUP_SCHEDULE=Mon..Sat 23:30\n');
  const bad = sb.mac('install');
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /serve un orario HH:MM/);
  assert.equal(fs.existsSync(sb.agents), false);
});
