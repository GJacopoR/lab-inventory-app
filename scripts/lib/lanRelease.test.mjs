// Test di update, rollback e stato del rilascio LAN (PR-10d, npm run test:scripts).
// Nessun container: un "docker" finto simula revisione Alembic, immagini, servizi fermi/avviati
// e controlli di salute. Gli script girano da un repository git temporaneo con i tag v1 e v2,
// mai dal repository reale.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FILES = [
  'scripts/lan-update.sh',
  'scripts/lan-rollback.sh',
  'scripts/lan-status.sh',
  'scripts/lan-backup.sh',
  'scripts/lan-restore.sh',
  'scripts/lan-compose.sh',
  'scripts/lib/lan-backup-lib.sh',
  'scripts/lib/lan-release-lib.sh',
  'deploy/lan/compose.yaml',
];

const FAKE_DOCKER = `#!/usr/bin/env bash
S="$FAKE_STATE"
echo "TAG=\${LAN_IMAGE_TAG:-} $*" >> "$FAKE_LOG"
args="$*"
last="\${@: -1}"
conf_tag() { sed -n 's/^LAN_IMAGE_TAG=//p' "$FAKE_CONF" | tail -n 1; }
case "$args" in
  *"ps --status running -q"*) if [ "$last" = backend ] && [ -f "$S/flap" ]; then rm -f "$S/flap"; exit 0; fi; [ -f "$S/stopped-$last" ] || { [ "$last" = web ] && [ "\${FAKE_WEB:-0}" != 1 ]; } || echo "id-$last" ;;
  *"ps -a -q"*) case "$last" in web) [ "\${FAKE_WEB:-0}" = 1 ] && echo id-web ;; ocr) ;; *) echo "id-$last" ;; esac ;;
  *"ps -q backend"*) echo id-backend ;;
  *"image inspect"*) [ "\${FAKE_NO_IMAGES:-0}" = 1 ] && exit 1 ;;
  *"{{.State.Status}}"*) case "$last" in id-migrate) echo "exited x" ;; *) echo "running healthy x" ;; esac ;;
  *"{{.Config.Image}}"*) cat "$S/image" ;;
  *" stop "*) shift_done=0; for a in "$@"; do [ "$shift_done" = 1 ] && touch "$S/stopped-$a"; [ "$a" = stop ] && shift_done=1; done ;;
  *" up -d"*) rm -f "$S"/stopped-*; echo "inventory-lan-unit-backend:$(conf_tag)" > "$S/image" ;;
  *'printf "%s" "$POSTGRES_DB"'*) printf inventory ;;
  *"pg_dump -Fc"*) [ "\${FAKE_FAIL:-}" = pg_dump ] && exit 1; printf 'PGDMP-fake-%s' "$RANDOM" ;;
  *"SELECT version_num"*) cat "$S/rev" || exit 1 ;;
  *"SELECT 1 FROM pg_database"*) [ ! -f "$S/oid" ] || echo 1 ;;
  *"SELECT oid FROM pg_database"*) [ -f "$S/db-down" ] && exit 1; [ ! -f "$S/oid" ] || cat "$S/oid" ;;
  *dropdb*) [ "\${FAKE_FAIL:-}" = dropdb ] && exit 1; rm -f "$S/oid" "$S/rev"; if [ "\${FAKE_FAIL:-}" = db-down ]; then touch "$S/db-down"; exit 1; fi ;;
  *createdb*) [ "\${FAKE_FAIL:-}" = createdb ] && exit 1; echo x >> "$S/oid-seq"; echo "new-$(wc -l < "$S/oid-seq" | tr -d ' ')" > "$S/oid" ;;
  *"pg_restore --list"*) cat >/dev/null; printf '1; 0 0 TABLE DATA public lots\\n' ;;
  *"pg_restore -U"*) cat >/dev/null; [ "\${FAKE_FAIL:-}" = pg_restore ] && exit 1; [ -z "\${FAKE_RESTORE_REV:-}" ] || echo "$FAKE_RESTORE_REV" > "$S/rev"; [ "\${FAKE_FAIL:-}" = midway ] && exit 1 ;;
  *"pg_tables"*) printf 'lots 3\\n' ;;
  *"tar -xzf - -C /data/uploads"*) cat >/dev/null; [ "\${FAKE_FAIL:-}" = uploads ] && exit 1; echo 2 ;;
  *"-C /data/uploads -czf - ."*) tar -C "$FAKE_UPLOADS" -czf - . ;;
  *"app.cli check-data"*) exit "\${FAKE_CHECK:-0}" ;;
  *"alembic downgrade"*) [ "\${FAKE_FAIL:-}" = downgrade ] && exit 1; echo "$last" > "$S/rev" ;;
  *"run --rm --no-deps -T migrate"*) [ "\${FAKE_FAIL:-}" = migrate ] && exit 1; echo "$FAKE_NEW_REV" > "$S/rev" ;;
  *"exec -T backend python -c"*) if [ -f "$S/ready-fail" ]; then rm -f "$S/ready-fail"; exit 1; fi; echo '{"db":true,"ocr":false}' ;;
  *" logs "*) [ "\${FAKE_FAIL:-}" = logs ] && exit 1; echo "2026-12-27T10:00:00Z riga di $last" ;;
  *) : ;;
esac
exit 0
`;

const git = (cwd, ...args) =>
  execFileSync('git', ['-c', 'user.name=test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'tag.gpgsign=false', ...args], {
    cwd,
    encoding: 'utf8',
  }).trim();

function sandbox({ newRev = '013_next' } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lan-release-test-')));
  const repo = path.join(dir, 'repo');
  for (const f of FILES) {
    fs.mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    fs.copyFileSync(path.join(ROOT, f), path.join(repo, f));
  }
  git(repo, 'init', '-q');
  git(repo, 'add', '-A');
  git(repo, 'commit', '-q', '-m', 'v1');
  git(repo, 'tag', 'v1');
  fs.writeFileSync(path.join(repo, 'VERSION'), '2\n');
  git(repo, 'add', 'VERSION');
  git(repo, 'commit', '-q', '-m', 'v2');
  git(repo, 'tag', 'v2');
  git(repo, 'checkout', '-q', '--detach', 'v1');

  const bin = path.join(dir, 'bin');
  const state = path.join(dir, 'state');
  const fake = path.join(dir, 'fake');
  const uploads = path.join(dir, 'uploads');
  for (const d of [bin, state, fake, uploads]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(uploads, 'a.png'), 'a');
  fs.writeFileSync(path.join(uploads, 'b.png'), 'b');
  fs.writeFileSync(path.join(bin, 'docker'), FAKE_DOCKER, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'systemctl'), '#!/usr/bin/env bash\necho active\n', { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'curl'), '#!/usr/bin/env bash\necho 200\n', { mode: 0o755 });
  fs.writeFileSync(path.join(fake, 'rev'), '012_db_constraints\n');
  fs.writeFileSync(path.join(fake, 'oid'), '16384\n');
  fs.writeFileSync(path.join(fake, 'image'), 'inventory-lan-unit-backend:v1\n');
  const conf = path.join(state, 'lan.conf');
  fs.writeFileSync(
    conf,
    [
      'COMPOSE_PROJECT_NAME=inventory-lan-unit',
      `LAN_STATE_DIR=${state}`,
      'LAN_SERVER_NAME=unit.invalid',
      'LAN_IMAGE_PREFIX=inventory-lan-unit',
      'LAN_IMAGE_TAG=v1',
      `LAN_BACKUP_DIR=${path.join(dir, 'backups')}`,
      '',
    ].join('\n'),
  );
  const log = path.join(dir, 'docker.txt');
  fs.writeFileSync(log, '');
  const env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    FAKE_LOG: log,
    FAKE_STATE: fake,
    FAKE_CONF: conf,
    FAKE_UPLOADS: uploads,
    FAKE_NEW_REV: newRev,
    LAN_STATE_DIR: '',
  };
  const script = (name) => path.join(repo, 'scripts', name);
  const run = (name, args = [], extra = {}) => {
    const res = spawnSync(script(name), ['--state-dir', state, ...args], { env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };
  // Comandi stampati da uno script per l'operatore (rientrati, con il percorso completo), da eseguire con shell().
  const printed = (out) => out.split('\n').filter((l) => l.startsWith(`    ${repo}/scripts/`)).map((l) => l.trim());
  const shell = (cmds, extra = {}) => {
    const res = spawnSync('bash', ['-c', `set -e\n${cmds.join('\n')}`], { cwd: os.tmpdir(), env: { ...env, ...extra }, encoding: 'utf8' });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };
  const confTag = () => fs.readFileSync(conf, 'utf8').match(/^LAN_IMAGE_TAG=(.*)$/m)[1];
  const head = () => git(repo, 'rev-parse', 'HEAD');
  const rev = () => fs.readFileSync(path.join(fake, 'rev'), 'utf8').trim();
  const dockerLog = () => fs.readFileSync(log, 'utf8');
  return { dir, repo, state, fake, conf, log, run, printed, shell, confTag, head, rev, dockerLog, tagCommit: (t) => git(repo, 'rev-parse', `${t}^{commit}`) };
}

function assertOrder(text, patterns) {
  let pos = -1;
  for (const p of patterns) {
    const i = text.indexOf(p, pos + 1);
    assert.ok(i > pos, `"${p}" non trovato dopo la posizione ${pos}`);
    pos = i;
  }
}

// --- lan-update.sh ------------------------------------------------------------------------
test('update v1 -> v2: build, backup, check-data, fermo, migrazione, switch, avvio (in quest’ordine)', () => {
  const sb = sandbox();
  const res = sb.run('lan-update.sh', ['v2']);
  assert.equal(res.code, 0, res.out);
  assert.equal(sb.confTag(), 'v2');
  assert.equal(sb.head(), sb.tagCommit('v2'));
  assert.equal(sb.rev(), '013_next');
  assertOrder(sb.dockerLog(), [
    'TAG=v2 compose -f', // build dalla copia esportata del tag
    'pg_dump -Fc',
    'app.cli check-data',
    'stop backend',
    'run --rm --no-deps -T migrate',
    'up -d --wait',
  ]);
  assert.match(sb.dockerLog(), /TAG=v2 compose -f \S+\/\.build-v2\/deploy\/lan\/compose\.yaml[^\n]* build backend/);
  const prev = fs.readFileSync(path.join(sb.state, 'release.previous'), 'utf8');
  assert.match(prev, /^tag=v1$/m);
  assert.match(prev, new RegExp(`^commit=${sb.tagCommit('v1')}$`, 'm'));
  assert.match(prev, /^revision=012_db_constraints$/m);
  assert.match(prev, /^backup=backup-\d{8}T\d{6}Z$/m);
  assert.match(fs.readFileSync(path.join(sb.state, 'release.current'), 'utf8'), /^tag=v2$/m);
  assert.match(fs.readFileSync(path.join(sb.state, 'releases.log'), 'utf8'), /\tupdate\tv1\tv2\tok\t012_db_constraints\t013_next\t/);
  assert.ok(!fs.existsSync(path.join(sb.state, '.build-v2')), 'cartella di build rimossa');
  assert.ok(!fs.existsSync(path.join(sb.state, '.lock')), 'lock rilasciato');
  assert.match(res.out, /UPDATE COMPLETATO: v1 -> v2/);
  assert.equal(sb.run('lan-update.sh', ['v2']).out.includes('nulla da fare'), true);
});

test('update: i log della versione vecchia si salvano prima del fermo, 600 in cartella 700, ultimi 5 file (D26)', () => {
  const sb = sandbox();
  const dir = path.join(sb.state, 'logs');
  fs.mkdirSync(dir, { mode: 0o755 });
  const old = [1, 2, 3, 4, 5, 6].map((n) => `v0-2026120${n}T100000Z.txt`);
  old.forEach((name, i) => {
    fs.writeFileSync(path.join(dir, name), 'vecchio');
    fs.utimesSync(path.join(dir, name), 1000 + i, 1000 + i);
  });
  fs.writeFileSync(path.join(dir, 'appunti.txt'), 'non è un log salvato');
  const res = sb.run('lan-update.sh', ['v2'], { FAKE_WEB: '1' });
  assert.equal(res.code, 0, res.out);
  assertOrder(sb.dockerLog(), ['app.cli check-data', 'logs --no-color --timestamps --tail 100000 backend', '--tail 100000 web', 'stop backend web']);
  const names = fs.readdirSync(dir).sort();
  const saved = names.filter((n) => /^v1-\d{8}T\d{6}Z\.txt$/.test(n));
  assert.equal(saved.length, 1, names.join(' '));
  assert.deepEqual(names, ['appunti.txt', ...old.slice(2), saved[0]]);
  const text = fs.readFileSync(path.join(dir, saved[0]), 'utf8');
  assert.match(text, /=== backend \(v1\)\n.*riga di backend\n=== web \(v1\)\n.*riga di web\n/);
  assert.equal((fs.statSync(path.join(dir, saved[0])).mode & 0o777).toString(8), '600');
  assert.equal((fs.statSync(dir).mode & 0o777).toString(8), '700');
});

test('update: log non salvabili → avviso, l’update va avanti e non lascia file a metà (D26)', () => {
  const failing = sandbox();
  const res = failing.run('lan-update.sh', ['v2'], { FAKE_FAIL: 'logs' });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /log della versione v1 non salvati; l'update prosegue/);
  assert.equal(failing.confTag(), 'v2');
  assert.deepEqual(fs.readdirSync(path.join(failing.state, 'logs')), []);
  const blocked = sandbox();
  fs.writeFileSync(path.join(blocked.state, 'logs'), 'un file al posto della cartella');
  const other = blocked.run('lan-update.sh', ['v2']);
  assert.equal(other.code, 0, other.out);
  assert.match(other.out, /non salvati/);
  assert.equal(blocked.confTag(), 'v2');
});

test('update: nuova versione non sana → i suoi log si salvano prima del rollback automatico (D26)', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.fake, 'ready-fail'), '');
  const res = sb.run('lan-update.sh', ['v2']);
  assert.match(res.out, /ROLLBACK COMPLETATO: v2 -> v1/);
  // Il rollback ricrea i container: dopo, i log della v2 non ci sono più.
  assertOrder(sb.dockerLog(), ['up -d --wait', 'logs --no-color', 'alembic downgrade']);
  const dir = path.join(sb.state, 'logs');
  const names = fs.readdirSync(dir).sort();
  assert.deepEqual(names.map((n) => n.replace(/\d{8}T\d{6}Z/, 'DATA')), ['v1-DATA.txt', 'v2-DATA.txt']);
  assert.match(fs.readFileSync(path.join(dir, names[1]), 'utf8'), /=== backend \(v2\)\n.*riga di backend\n/);
  assert.ok(res.out.includes(`Log della versione v2 salvati in ${path.join(dir, names[1])}.`), res.out);

  // Log non salvabili: il rollback si fa lo stesso.
  const failing = sandbox();
  fs.writeFileSync(path.join(failing.fake, 'ready-fail'), '');
  const other = failing.run('lan-update.sh', ['v2'], { FAKE_FAIL: 'logs' });
  assert.match(other.out, /log della versione v2 non salvati; il rollback prosegue/);
  assert.match(other.out, /ROLLBACK COMPLETATO: v2 -> v1/);
  assert.equal(failing.confTag(), 'v1');
});

test('update con web: build di backend e web, /ready controllato anche attraverso nginx', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.dir, 'bin', 'curl'), '#!/usr/bin/env bash\necho "curl $*" >> "$FAKE_LOG"\nprintf 200\n', { mode: 0o755 });
  const res = sb.run('lan-update.sh', ['v2'], { FAKE_WEB: '1' });
  assert.equal(res.code, 0, res.out);
  assert.match(sb.dockerLog(), /TAG=v2 compose -f [^\n]* build backend web/);
  assert.match(sb.dockerLog(), /stop backend web/);
  assert.match(sb.dockerLog(), /up -d --wait --wait-timeout 300 db migrate backend web/);
  assert.match(sb.dockerLog(), /curl [^\n]*https:\/\/127\.0\.0\.1:443\/ready/);
  const nginxDown = sandbox();
  fs.writeFileSync(path.join(nginxDown.dir, 'bin', 'curl'), '#!/usr/bin/env bash\nprintf 502\n', { mode: 0o755 });
  const bad = nginxDown.run('lan-update.sh', ['v2', '--no-auto-rollback'], { FAKE_WEB: '1' });
  assert.notEqual(bad.code, 0);
  assert.match(bad.out, /attraverso nginx ha risposto '502'/);
});

test('update: rifiuti prima di toccare qualcosa (tag assente o non valido, checkout modificato)', () => {
  const sb = sandbox();
  for (const [args, re] of [
    [[], /tag di rilascio/],
    [['v9'], /non trovato/],
    [['v2;rm'], /tag non valido/],
    [['-x'], /opzione sconosciuta/],
  ]) {
    const res = sb.run('lan-update.sh', args);
    assert.notEqual(res.code, 0, args.join(' '));
    assert.match(res.out, re, args.join(' '));
  }
  fs.appendFileSync(path.join(sb.repo, 'deploy/lan/compose.yaml'), '\n# modifica locale\n');
  const dirty = sb.run('lan-update.sh', ['v2']);
  assert.notEqual(dirty.code, 0);
  assert.match(dirty.out, /modifiche ai file tracciati/);
  assert.equal(sb.dockerLog(), '', 'nessun comando docker eseguito');
  assert.equal(sb.confTag(), 'v1');
});

test('update: violazioni di check-data → annullato prima del fermo, nulla cambia', () => {
  const sb = sandbox();
  const res = sb.run('lan-update.sh', ['v2'], { FAKE_CHECK: '1' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /check-data ha trovato dati/);
  assert.ok(!/ stop /.test(sb.dockerLog()), 'servizi non fermati');
  assert.ok(!/run --rm --no-deps -T migrate\n/.test(sb.dockerLog()));
  assert.equal(sb.confTag(), 'v1');
  assert.equal(sb.head(), sb.tagCommit('v1'));
  assert.equal(sb.rev(), '012_db_constraints');
  assert.ok(!fs.existsSync(path.join(sb.state, 'release.previous')));
  assert.match(fs.readFileSync(path.join(sb.state, 'releases.log'), 'utf8'), /\tupdate\tv1\tv2\tfallito: check-data/);
});

test('update: migrazione fallita → riparte la versione precedente, tag e checkout invariati', () => {
  const sb = sandbox();
  const res = sb.run('lan-update.sh', ['v2'], { FAKE_FAIL: 'migrate' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /Versione precedente \(v1\) di nuovo in esercizio/);
  assertOrder(sb.dockerLog(), ['stop backend', 'run --rm --no-deps -T migrate', 'up -d --wait']);
  assert.ok(sb.dockerLog().split('\n').some((l) => l.startsWith('TAG= ') && l.includes('up -d --wait')), 'riavvio con la configurazione in uso');
  assert.equal(sb.confTag(), 'v1');
  assert.equal(sb.head(), sb.tagCommit('v1'));
  assert.equal(sb.rev(), '012_db_constraints');
});

test('update: nuova versione non sana → rollback automatico a v1 con downgrade', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.fake, 'ready-fail'), '');
  const res = sb.run('lan-update.sh', ['v2']);
  assert.notEqual(res.code, 0);
  assert.match(res.out, /rollback automatico a v1/);
  assert.match(res.out, /ROLLBACK COMPLETATO: v2 -> v1/);
  assert.match(sb.dockerLog(), /alembic downgrade 012_db_constraints/);
  assert.equal(sb.confTag(), 'v1');
  assert.equal(sb.head(), sb.tagCommit('v1'));
  assert.equal(sb.rev(), '012_db_constraints');
});

test('update --no-auto-rollback: la nuova versione resta, con l’istruzione per il rollback', () => {
  const sb = sandbox();
  fs.writeFileSync(path.join(sb.fake, 'ready-fail'), '');
  const res = sb.run('lan-update.sh', ['v2', '--no-auto-rollback']);
  assert.notEqual(res.code, 0);
  assert.match(res.out, /lan-rollback\.sh/);
  assert.ok(!/alembic downgrade/.test(sb.dockerLog()));
  assert.equal(sb.confTag(), 'v2');
});

// --- lan-rollback.sh ----------------------------------------------------------------------
test('rollback con schema cambiato: backup di sicurezza, fermo, downgrade, switch; un passo solo', () => {
  const sb = sandbox();
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  fs.writeFileSync(sb.log, '');
  const res = sb.run('lan-rollback.sh');
  assert.equal(res.code, 0, res.out);
  assertOrder(sb.dockerLog(), ['pg_dump -Fc', 'stop backend', 'alembic downgrade 012_db_constraints', 'up -d --wait']);
  assert.equal(sb.confTag(), 'v1');
  assert.equal(sb.head(), sb.tagCommit('v1'));
  assert.equal(sb.rev(), '012_db_constraints');
  assert.ok(!fs.existsSync(path.join(sb.state, 'release.previous')));
  assert.match(fs.readFileSync(path.join(sb.state, 'release.current'), 'utf8'), /^note=rollback da v2$/m);
  const again = sb.run('lan-rollback.sh');
  assert.notEqual(again.code, 0);
  assert.match(again.out, /nessun update da annullare/);
});

test('rollback: downgrade fallito → schema e versione attuale restano, suggerito --restore-backup', () => {
  const sb = sandbox();
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  const res = sb.run('lan-rollback.sh', [], { FAKE_FAIL: 'downgrade' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /--restore-backup/);
  assert.equal(sb.confTag(), 'v2');
  assert.equal(sb.head(), sb.tagCommit('v2'));
  assert.equal(sb.rev(), '013_next');
  assert.ok(fs.existsSync(path.join(sb.state, 'release.previous')), 'rollback ancora possibile');
});

test('rollback --restore-backup: restore del backup dell’update poi switch a v1', () => {
  const sb = sandbox();
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  const backup = fs.readFileSync(path.join(sb.state, 'release.previous'), 'utf8').match(/^backup=(.*)$/m)[1];
  fs.writeFileSync(sb.log, '');
  const res = sb.run('lan-rollback.sh', ['--restore-backup'], { FAKE_RESTORE_REV: '012_db_constraints' });
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, new RegExp(`Backup: \\S*${backup}`));
  assertOrder(sb.dockerLog(), ['stop backend', 'pg_dump -Fc', 'dropdb', 'pg_restore -U', 'up -d --wait']);
  assert.ok(!/alembic downgrade/.test(sb.dockerLog()));
  assert.equal(sb.confTag(), 'v1');
  assert.equal(sb.head(), sb.tagCommit('v1'));
  assert.equal(sb.rev(), '012_db_constraints');
  assert.ok(!fs.existsSync(path.join(sb.state, 'release.previous')));
});

// --- rollback --restore-backup quando qualcosa manca o si rompe (D59, D35) --------------------
const V1 = { FAKE_RESTORE_REV: '012_db_constraints' };

/** Sandbox già aggiornata a v2, con il nome e la cartella del backup preso dall'update. */
function updated() {
  const sb = sandbox();
  const res = sb.run('lan-update.sh', ['v2']);
  assert.equal(res.code, 0, res.out);
  const previous = path.join(sb.state, 'release.previous');
  const prevText = fs.readFileSync(previous, 'utf8');
  const backup = prevText.match(/^backup=(.*)$/m)[1];
  fs.writeFileSync(sb.log, '');
  return { ...sb, previous, prevText, backup, backups: path.join(sb.dir, 'backups'), backupDir: path.join(sb.dir, 'backups', backup) };
}

/** Versione in uso e release.previous come subito dopo l'update: il rollback si può rilanciare. */
function assertStillV2(sb) {
  assert.equal(sb.confTag(), 'v2');
  assert.equal(sb.head(), sb.tagCommit('v2'));
  assert.equal(fs.readFileSync(sb.previous, 'utf8'), sb.prevText);
  assert.match(fs.readFileSync(path.join(sb.state, 'release.current'), 'utf8'), /^tag=v2$/m);
}

test('rollback --restore-backup: backup assente, rovinato o con un’altra revisione → rifiutato prima del fermo', () => {
  const cases = {
    assente: [(sb) => fs.rmSync(sb.backupDir, { recursive: true }), /non è un backup dentro/],
    rovinato: [(sb) => fs.appendFileSync(path.join(sb.backupDir, 'db.dump'), 'x'), /checksum di db\.dump/],
    'altra revisione': [
      (sb) => fs.writeFileSync(sb.previous, (sb.prevText = sb.prevText.replace('revision=012_db_constraints', 'revision=011_altra'))),
      /revisione Alembic '012_db_constraints' invece di '011_altra'/,
    ],
    'non indicato': [(sb) => fs.writeFileSync(sb.previous, (sb.prevText = sb.prevText.replace(/^backup=.*\n/m, ''))), /non indica il backup/],
  };
  for (const [what, [breakIt, re]] of Object.entries(cases)) {
    const sb = updated();
    breakIt(sb);
    const res = sb.run('lan-rollback.sh', ['--restore-backup'], { ...V1, FAKE_NO_IMAGES: '1' });
    assert.notEqual(res.code, 0, what);
    assert.match(res.out, re, what);
    assert.match(res.out, /nulla è stato fermato né modificato/, what);
    assert.ok(!/ stop | build |dropdb|pg_dump| up -d/.test(sb.dockerLog()), `${what}: ${sb.dockerLog()}`);
    assertStillV2(sb);
    assert.equal(sb.rev(), '013_next', what);
    if (what === 'altra revisione') continue;
    // Il comando suggerito (rollback con downgrade) funziona così com'è stampato.
    const plain = sb.shell(sb.printed(res.out));
    assert.equal(plain.code, 0, plain.out);
    assert.equal(sb.confTag(), 'v1');
    assert.equal(sb.rev(), '012_db_constraints');
  }
});

test('rollback --restore-backup: backup locale rovinato ma copia fuori sede valida → usa la copia', () => {
  const sb = sandbox();
  const copy = path.join(sb.dir, 'nas');
  fs.mkdirSync(copy);
  fs.writeFileSync(path.join(copy, '.lan-backups'), 'm');
  fs.appendFileSync(sb.conf, `LAN_BACKUP_COPY_DIR=${copy}\n`);
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  const [backup] = fs.readdirSync(copy).filter((n) => n.startsWith('backup-'));
  fs.appendFileSync(path.join(sb.dir, 'backups', backup, 'uploads.tar.gz'), 'x');
  const res = sb.run('lan-rollback.sh', ['--restore-backup'], V1);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, new RegExp(`Backup: ${path.join(copy, backup)}`));
  assert.equal(sb.confTag(), 'v1');
});

test('rollback --restore-backup: restore fallito prima di toccare il DB → riparte v2, rollback ancora possibile', () => {
  // pg_dump: fallisce il backup di sicurezza; dropdb: fallisce il primo passo dopo il fermo.
  for (const fail of ['pg_dump', 'dropdb']) {
    const sb = updated();
    const res = sb.run('lan-rollback.sh', ['--restore-backup'], { ...V1, FAKE_FAIL: fail });
    assert.notEqual(res.code, 0, fail);
    assert.match(res.out, /prima di toccare il database/, fail);
    assert.match(res.out, /Versione v2 di nuovo in esercizio/, fail);
    assertOrder(sb.dockerLog(), ['stop backend', 'up -d --wait']);
    assert.ok(!fs.existsSync(path.join(sb.fake, 'stopped-backend')), `${fail}: backend riavviato`);
    assert.equal(fs.readFileSync(path.join(sb.fake, 'image'), 'utf8').trim(), 'inventory-lan-unit-backend:v2');
    assertStillV2(sb);
    assert.equal(sb.rev(), '013_next');
    assert.ok(!fs.existsSync(path.join(sb.state, '.lock')), 'lock rilasciato');
    assert.ok(!fs.existsSync(path.join(sb.state, '.restore-incomplete')), `${fail}: database non segnato come incompleto`);
    assert.match(fs.readFileSync(path.join(sb.state, 'releases.log'), 'utf8'), /\trollback\tv2\tv1\tfallito: restore del backup/);
    // Tolta la causa, lo stesso comando riesce.
    const again = sb.run('lan-rollback.sh', ['--restore-backup'], V1);
    assert.equal(again.code, 0, again.out);
    assert.equal(sb.confTag(), 'v1');
  }
});

test('rollback --restore-backup: restore fallito a DB già sostituito → servizi fermi e comandi pronti da copiare', () => {
  // createdb: DB cancellato; pg_restore: DB ricreato ma vuoto; midway: revisione già scritta, dati no;
  // uploads: DB a posto, upload no.
  for (const fail of ['createdb', 'pg_restore', 'midway', 'uploads']) {
    const broken = () => {
      const sb = updated();
      const res = sb.run('lan-rollback.sh', ['--restore-backup'], { ...V1, FAKE_FAIL: fail });
      assert.notEqual(res.code, 0, fail);
      assert.match(res.out, /cancellato o ripristinato solo in parte/, fail);
      assert.ok(!/ up -d/.test(sb.dockerLog()), `${fail}: servizi non riavviati su un DB incompleto`);
      assertStillV2(sb);
      const safety = fs.readFileSync(path.join(sb.backups, 'LAST_SUCCESS'), 'utf8').trim();
      assert.notEqual(safety, sb.backup);
      assert.match(fs.readFileSync(path.join(sb.state, 'releases.log'), 'utf8'), new RegExp(`dati di prima in ${safety}`));
      const cmds = sb.printed(res.out);
      assert.equal(cmds.some((c) => c.includes('dropdb')), fail !== 'createdb', `${fail}: ${cmds.join('\n')}`);
      return { sb, safety, cmds };
    };
    // Strada 1: di nuovo il rollback a v1.
    const one = broken();
    const retry = one.sb.shell(one.cmds.filter((c) => /dropdb|lan-rollback/.test(c)), V1);
    assert.equal(retry.code, 0, `${fail}: ${retry.out}`);
    assert.equal(one.sb.confTag(), 'v1');
    assert.equal(one.sb.head(), one.sb.tagCommit('v1'));
    assert.equal(one.sb.rev(), '012_db_constraints');
    assert.ok(!fs.existsSync(one.sb.previous));
    // Strada 2: resta v2 con i dati salvati dal backup di sicurezza.
    const two = broken();
    const back = two.sb.shell(two.cmds.filter((c) => !c.includes('lan-rollback')), { FAKE_RESTORE_REV: '013_next' });
    assert.equal(back.code, 0, `${fail}: ${back.out}`);
    assert.match(back.out, new RegExp(`Backup: \\S*${two.safety}`));
    assert.equal(two.sb.rev(), '013_next');
    assertStillV2(two.sb);
    assert.ok(!fs.existsSync(path.join(two.sb.fake, 'stopped-backend')));
  }
});

test('restore interrotto a metà: nessun comando riesce sui dati incompleti, i dati di prima restano nel primo backup', () => {
  // La revisione di v1 è già nel database quando pg_restore si rompe: sembra a posto, ma mancano dati.
  const MIDWAY = { ...V1, FAKE_FAIL: 'midway' };
  const lastBackup = (sb) => fs.readFileSync(path.join(sb.backups, 'LAST_SUCCESS'), 'utf8').trim();
  const sb = updated();
  const first = sb.run('lan-rollback.sh', ['--restore-backup'], MIDWAY);
  assert.notEqual(first.code, 0);
  assert.equal(sb.rev(), '012_db_constraints');
  const safety = lastBackup(sb);
  fs.writeFileSync(sb.log, '');
  const next = [['lan-rollback.sh'], ['lan-rollback.sh', '--restore-backup'], ['lan-backup.sh'], ['lan-update.sh', 'v1'], ['lan-restore.sh', sb.backup, '--replace-live']];
  for (const [name, ...args] of next) {
    const res = sb.run(name, args, V1);
    assert.notEqual(res.code, 0, `${name} ${args}: ${res.out}`);
    assert.match(res.out, /è incompleto/, name);
    assert.ok(res.out.includes(`I dati di prima sono in ${safety}.`), `${name}: ${res.out}`);
    assert.doesNotMatch(res.out, /COMPLETATO/, name);
  }
  assert.ok(!/ stop |dropdb|pg_dump| up -d|-T migrate/.test(sb.dockerLog()), sb.dockerLog());
  assert.equal(lastBackup(sb), safety);
  assertStillV2(sb);
  assert.match(sb.run('lan-status.sh').out, new RegExp(`restore\\s+interrotto a metà.*${safety}.*PROBLEMA`));
  // Un secondo tentativo che si rompe indica ancora il primo backup di sicurezza, che funziona.
  const second = sb.shell(sb.printed(first.out).filter((c) => /dropdb|lan-rollback/.test(c)), MIDWAY);
  assert.notEqual(second.code, 0);
  assert.match(second.out, new RegExp(`con i dati di prima, salvati in ${safety}:`));
  const back = sb.shell(sb.printed(second.out).filter((c) => !c.includes('lan-rollback')), { FAKE_RESTORE_REV: '013_next' });
  assert.equal(back.code, 0, back.out);
  assertStillV2(sb);
  assert.equal(sb.run('lan-rollback.sh').code, 0, 'dati completi: il rollback è di nuovo possibile');

  // Lo stesso per un restore lanciato a mano, senza che lan-rollback.sh se ne accorga: conta il marcatore.
  const manual = updated();
  assert.notEqual(manual.run('lan-restore.sh', [manual.backup, '--replace-live'], MIDWAY).code, 0);
  assert.notEqual(manual.run('lan-rollback.sh').code, 0);
  assert.equal(manual.confTag(), 'v2');
  const help = manual.run('lan-backup.sh');
  const fixed = manual.shell(manual.printed(help.out), { FAKE_RESTORE_REV: '013_next' });
  assert.equal(fixed.code, 0, fixed.out);
  assert.equal(manual.run('lan-backup.sh').code, 0);
  // Marcatore rimasto ma database mai toccato (stesso OID): nessun blocco.
  fs.writeFileSync(path.join(manual.state, '.restore-incomplete'), `safety=${safety}\noid_before=${fs.readFileSync(path.join(manual.fake, 'oid'), 'utf8')}`);
  assert.equal(manual.run('lan-backup.sh').code, 0);
});

test('rollback: backend che si riavvia a tratti → fermato lo stesso, riparte solo la versione precedente', () => {
  // "flap": al primo controllo il backend non risulta attivo, subito dopo sì.
  const flapping = () => {
    const sb = updated();
    fs.writeFileSync(path.join(sb.fake, 'flap'), '');
    return sb;
  };
  for (const [args, env, step] of [[['--restore-backup'], V1, 'pg_dump -Fc'], [[], {}, 'alembic downgrade']]) {
    const sb = flapping();
    const res = sb.run('lan-rollback.sh', args, env);
    assert.equal(res.code, 0, res.out);
    assertOrder(sb.dockerLog(), ['stop backend', step, 'up -d --wait']);
    assert.equal(sb.dockerLog().match(/ up -d/g).length, 1, 'un solo avvio, dopo lo switch');
    assert.equal(sb.confTag(), 'v1');
    assert.equal(sb.rev(), '012_db_constraints');
  }
  const failed = flapping();
  const res = failed.run('lan-rollback.sh', [], { FAKE_FAIL: 'downgrade' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /i servizi sono fermi/);
  assert.equal(failed.shell(failed.printed(res.out)).code, 0);
  assert.ok(!fs.existsSync(path.join(failed.fake, 'stopped-backend')));
  assertStillV2(failed);
});

test('rollback --restore-backup: PostgreSQL non risponde dopo l’errore → nessun comando che cancella dati', () => {
  const sb = updated();
  const res = sb.run('lan-rollback.sh', ['--restore-backup'], { ...V1, FAKE_FAIL: 'db-down' });
  assert.notEqual(res.code, 0);
  assert.match(res.out, /non so se il database è stato toccato/);
  assert.ok(!sb.printed(res.out).some((c) => c.includes('dropdb')));
  assert.ok(!/ up -d/.test(sb.dockerLog()));
  assertStillV2(sb);
  fs.rmSync(path.join(sb.fake, 'db-down'));
  const again = sb.shell(sb.printed(res.out), V1);
  assert.equal(again.code, 0, again.out);
  assert.equal(sb.confTag(), 'v1');
});

test('rollback: database in uso incompleto → spiegato prima di fermare qualcosa', () => {
  const sb = updated();
  fs.rmSync(path.join(sb.fake, 'rev'));
  const plain = sb.run('lan-rollback.sh');
  assert.notEqual(plain.code, 0);
  assert.match(plain.out, /manca o è incompleto.*--restore-backup/);
  const res = sb.run('lan-rollback.sh', ['--restore-backup'], V1);
  assert.notEqual(res.code, 0);
  assert.match(res.out, /è incompleto/);
  assert.ok(!/ stop |dropdb| up -d/.test(sb.dockerLog()));
  assertStillV2(sb);
  const fixed = sb.shell(sb.printed(res.out), V1);
  assert.equal(fixed.code, 0, fixed.out);
  assert.equal(sb.confTag(), 'v1');
});

test('rollback: v1 non parte dopo lo switch → release.previous resta e il comando stampato lo completa', () => {
  for (const [args, env] of [[[], {}], [['--restore-backup'], V1]]) {
    const sb = updated();
    fs.writeFileSync(path.join(sb.fake, 'ready-fail'), '');
    const res = sb.run('lan-rollback.sh', args, env);
    assert.notEqual(res.code, 0);
    assert.match(res.out, /completa il rollback senza --restore-backup/);
    // Dopo lo switch il comando è quello di v1, che può cancellare release.previous prima dell'avvio.
    assert.match(res.out, /'nessun update da annullare'.*\.\/inventory start/);
    assert.equal(sb.confTag(), 'v1');
    assert.ok(fs.existsSync(sb.previous));
    fs.writeFileSync(sb.log, '');
    const again = sb.shell(sb.printed(res.out));
    assert.equal(again.code, 0, again.out);
    assert.ok(!/alembic downgrade|dropdb/.test(sb.dockerLog()), 'nessun secondo downgrade o restore');
    assert.ok(!fs.existsSync(sb.previous));
  }
});

test('retention: un altro backup lo stesso giorno non cancella quello dell’update; dopo un nuovo update sì', () => {
  const sb = updated();
  const second = sb.run('lan-backup.sh');
  assert.equal(second.code, 0, second.out);
  assert.match(second.out, new RegExp(`conservato ${sb.backup}`));
  assert.ok(fs.existsSync(sb.backupDir));
  const res = sb.run('lan-rollback.sh', ['--restore-backup'], V1);
  assert.equal(res.code, 0, res.out);
  assert.equal(sb.confTag(), 'v1');

  // Due update di fila: durante il backup del secondo il primo è ancora protetto, poi non più.
  const two = updated();
  const next = two.run('lan-update.sh', ['v1'], { FAKE_NEW_REV: '014_dopo' });
  assert.equal(next.code, 0, next.out);
  assert.match(next.out, new RegExp(`conservato ${two.backup}`));
  const newer = fs.readFileSync(two.previous, 'utf8').match(/^backup=(.*)$/m)[1];
  assert.notEqual(newer, two.backup);
  assert.equal(two.run('lan-backup.sh').code, 0);
  assert.ok(!fs.existsSync(two.backupDir), 'il backup del primo update segue di nuovo la retention');
  assert.ok(fs.existsSync(path.join(two.backups, newer)));
});

test('rollback con schema invariato: nessun downgrade né backup, solo switch', () => {
  const sb = sandbox({ newRev: '012_db_constraints' });
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  fs.writeFileSync(sb.log, '');
  const res = sb.run('lan-rollback.sh');
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /Schema invariato/);
  assert.ok(!/alembic downgrade|pg_dump/.test(sb.dockerLog()));
  assert.equal(sb.confTag(), 'v1');
});

test('rollback: immagini della versione precedente assenti → ricostruite dal commit registrato', () => {
  const sb = sandbox();
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  fs.writeFileSync(sb.log, '');
  const res = sb.run('lan-rollback.sh', [], { FAKE_NO_IMAGES: '1' });
  assert.equal(res.code, 0, res.out);
  assert.match(sb.dockerLog(), /TAG=v1 compose -f \S+\/\.build-v1\/deploy\/lan\/compose\.yaml[^\n]* build backend/);
});

// --- Funzioni comuni ----------------------------------------------------------------------
test('lr_conf_set sostituisce o aggiunge una chiave senza toccare le altre; lr_valid_tag', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lan-release-lib-'));
  const f = path.join(dir, 'lan.conf');
  fs.writeFileSync(f, '# commento\nA=1\nLAN_IMAGE_TAG=local\nB=x=y\n', { mode: 0o644 });
  const lib = `. "${ROOT}/scripts/lib/lan-backup-lib.sh"; . "${ROOT}/scripts/lib/lan-release-lib.sh";`;
  const sh = (s) => spawnSync('bash', ['-c', `set -euo pipefail; ${lib} ${s}`], { encoding: 'utf8' });
  assert.equal(sh(`lr_conf_set "${f}" LAN_IMAGE_TAG v1.2.0 && lr_conf_set "${f}" NEW 5`).status, 0);
  assert.equal(fs.readFileSync(f, 'utf8'), '# commento\nA=1\nLAN_IMAGE_TAG=v1.2.0\nB=x=y\nNEW=5\n');
  assert.equal((fs.statSync(f).mode & 0o777).toString(8), '644');
  for (const ok of ['v1.2.0', 'v10.0.0-rc.1', 'local', 'drill_v2']) assert.equal(sh(`lr_valid_tag "${ok}"`).status, 0, ok);
  for (const bad of ['', '-v1', '.v1', 'v1/2', 'v1;rm', 'v 1', 'x'.repeat(129)]) assert.notEqual(sh(`lr_valid_tag "${bad}"`).status, 0, bad);
});

// --- lan-status.sh ------------------------------------------------------------------------
function withCert(sb, days) {
  const certs = path.join(sb.state, 'certs');
  fs.mkdirSync(certs, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days), '-subj', '/CN=unit.invalid',
    '-keyout', path.join(certs, 'privkey.pem'), '-out', path.join(certs, 'fullchain.pem')], { stdio: 'ignore' });
}

/** Pianificazione su macOS simulata: "launchctl print" riesce solo se l'agente è attivo. */
function schedule(sb, active) {
  const file = path.join(sb.dir, 'launchctl');
  fs.writeFileSync(file, `#!/usr/bin/env bash\nexit ${active ? 0 : 113}\n`, { mode: 0o755 });
  return { LAN_OS: 'Darwin', LAN_LAUNCHCTL: file, LAN_AGENTS_DIR: path.join(sb.dir, 'agents') };
}

test('status: backup non pianificato su macOS → esito 1 con il comando; soglia da lan.conf', () => {
  const sb = sandbox();
  withCert(sb, 90);
  assert.equal(sb.run('lan-backup.sh').code, 0);
  const res = sb.run('lan-status.sh', [], schedule(sb, false));
  assert.equal(res.code, 1, res.out);
  assert.match(res.out, /backup pianificato\s+NO: \.\/inventory backup-schedule plan.*PROBLEMA/);
  const [name] = fs.readdirSync(path.join(sb.dir, 'backups')).filter((n) => n.startsWith('backup-'));
  const old = new Date(Date.now() - 30 * 3600e3).toISOString().replace(/[-:]|\.\d+/g, '');
  fs.renameSync(path.join(sb.dir, 'backups', name), path.join(sb.dir, 'backups', `backup-${old}`));
  assert.equal(sb.run('lan-status.sh', [], schedule(sb, true)).code, 0, '30 ore: entro le 36 predefinite');
  fs.appendFileSync(path.join(sb.state, 'lan.conf'), 'LAN_BACKUP_ALERT_HOURS=24\n');
  assert.match(sb.run('lan-status.sh', [], schedule(sb, true)).out, /30 h fa, oltre 24 h/);
});

test('status: tutto in ordine → esito 0; backup fallito o certificato in scadenza → esito 1', () => {
  const sb = sandbox();
  withCert(sb, 90);
  const sched = schedule(sb, true);
  assert.equal(sb.run('lan-backup.sh').code, 0);
  const res = sb.run('lan-status.sh', [], sched);
  assert.equal(res.code, 0, res.out);
  assert.match(res.out, /backup pianificato\s+attivo/);
  assert.match(res.out, /in esercizio\s+v1/);
  assert.match(res.out, /revisione Alembic\s+012_db_constraints/);
  assert.match(res.out, /ultimo backup\s+backup-\d{8}T\d{6}Z \(\d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC, 0 h fa\)/);
  assert.match(res.out, /esito ultimo backup\s+OK/);
  assert.match(res.out, /URL\s+https:\/\//);
  assert.match(res.out, /Esito: OK/);
  const soon = sb.run('lan-status.sh', [], { ...sched, LAN_STATUS_CERT_MIN_DAYS: '120' });
  assert.equal(soon.code, 1);
  assert.match(soon.out, /entro 120 giorni/);
  fs.writeFileSync(path.join(sb.dir, 'backups', 'BACKUP_FAILED'), 'Backup FALLITO il ...\nPasso: pg_dump\n');
  const failed = sb.run('lan-status.sh', [], sched);
  assert.equal(failed.code, 1);
  assert.match(failed.out, /ultimo backup\s+FALLITO/);
  assert.doesNotMatch(failed.out, /esito ultimo backup\s+OK/);
});

test('status: nessun backup e rollback disponibile dopo un update', () => {
  const sb = sandbox();
  withCert(sb, 90);
  const res = sb.run('lan-status.sh');
  assert.equal(res.code, 1);
  assert.match(res.out, /nessun backup/);
  assert.equal(sb.run('lan-update.sh', ['v2']).code, 0);
  const after = sb.run('lan-status.sh');
  assert.match(after.out, /rollback possibile a\s+v1/);
  assert.match(after.out, /in esercizio\s+v2/);
});
