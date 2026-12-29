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
  *"ps --status running -q"*) [ -f "$S/stopped-$last" ] || { [ "$last" = web ] && [ "\${FAKE_WEB:-0}" != 1 ]; } || echo "id-$last" ;;
  *"ps -a -q"*) case "$last" in web) [ "\${FAKE_WEB:-0}" = 1 ] && echo id-web ;; ocr) ;; *) echo "id-$last" ;; esac ;;
  *"ps -q backend"*) echo id-backend ;;
  *"image inspect"*) [ "\${FAKE_NO_IMAGES:-0}" = 1 ] && exit 1 ;;
  *"{{.State.Status}}"*) case "$last" in id-migrate) echo "exited x" ;; *) echo "running healthy x" ;; esac ;;
  *"{{.Config.Image}}"*) cat "$S/image" ;;
  *" stop "*) shift_done=0; for a in "$@"; do [ "$shift_done" = 1 ] && touch "$S/stopped-$a"; [ "$a" = stop ] && shift_done=1; done ;;
  *" up -d"*) rm -f "$S"/stopped-*; echo "inventory-lan-unit-backend:$(conf_tag)" > "$S/image" ;;
  *'printf "%s" "$POSTGRES_DB"'*) printf inventory ;;
  *"pg_dump -Fc"*) printf 'PGDMP-fake-%s' "$RANDOM" ;;
  *"SELECT version_num"*) cat "$S/rev" ;;
  *"SELECT 1 FROM pg_database"*) echo 1 ;;
  *"pg_restore --list"*) cat >/dev/null; printf '1; 0 0 TABLE DATA public lots\\n' ;;
  *"pg_restore -U"*) cat >/dev/null; [ -z "\${FAKE_RESTORE_REV:-}" ] || echo "$FAKE_RESTORE_REV" > "$S/rev" ;;
  *"pg_tables"*) printf 'lots 3\\n' ;;
  *"tar -xzf - -C /data/uploads"*) cat >/dev/null; echo 2 ;;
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
  const confTag = () => fs.readFileSync(conf, 'utf8').match(/^LAN_IMAGE_TAG=(.*)$/m)[1];
  const head = () => git(repo, 'rev-parse', 'HEAD');
  const rev = () => fs.readFileSync(path.join(fake, 'rev'), 'utf8').trim();
  const dockerLog = () => fs.readFileSync(log, 'utf8');
  return { dir, repo, state, fake, conf, log, run, confTag, head, rev, dockerLog, tagCommit: (t) => git(repo, 'rev-parse', `${t}^{commit}`) };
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

test('rollback --restore-backup: switch a v1 poi restore del backup dell’update', () => {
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
  assert.equal(sb.rev(), '012_db_constraints');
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
