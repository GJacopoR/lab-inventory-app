// Test del punto d'ingresso ./inventory (npm run test:scripts).
// Nessun container: ./inventory gira da un repository temporaneo con gli script lan-* finti (che
// registrano argomenti e umask) e con "docker" e "curl" finti nel PATH. Restano veri solo
// scripts/lib/lan-backup-lib.sh e openssl (certificati di prova).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

const STUB = (name) => `#!/usr/bin/env bash
echo "${name} $* | umask=$(umask)" >> "$FAKE_LOG"
${name === 'lan-install.sh' ? 'if [ "${1:-}" = "--check-permissions" ] || [ "${3:-}" = "--check-permissions" ]; then [ "${FAKE_PERMS:-0}" = 0 ] && { echo "Permessi: umask 0022, file del checkout leggibili."; exit 0; }; echo "ATTENZIONE: 3 file o cartelle del checkout non sono leggibili dagli altri utenti, es.:"; exit 1; fi' : ''}
${name === 'lan-compose.sh' ? `shift 2
case "$*" in
  "ps -q web") [ "\${FAKE_WEB_UP:-0}" = 1 ] && echo id-web ;;
  "ps -a -q "*) [ "\${FAKE_CONTAINERS:-0}" = 1 ] && echo "id-\${*: -1}" ;;
  "ps --status running -q db") [ "\${FAKE_DB_DOWN:-0}" = 1 ] || echo id-db ;;
  "up -d --wait"*) [ "\${FAKE_UP_FAIL:-0}" = 1 ] && exit 1 ;;
  "run --rm --no-deps backend python -m app.cli"*) exit "\${FAKE_CLI_EXIT:-0}" ;;
esac` : ''}
exit "\${FAKE_EXIT_${name.replace(/[^a-z]/g, '_')}:-0}"
`;

const FAKE_DOCKER = `#!/usr/bin/env bash
echo "docker $*" >> "$FAKE_LOG"
case "$*" in
  "compose version") exit 0 ;;
  "info") [ "\${FAKE_DOCKER_DOWN:-0}" = 1 ] && exit 1; exit 0 ;;
  "info --format {{.MemTotal}}") echo "\${FAKE_MEM:-8589934592}" ;;
  "info --format {{.OperatingSystem}}") echo "Fake OS" ;;
  "image inspect"*) [ "\${FAKE_NO_OCR:-0}" = 1 ] && exit 1; exit 0 ;;
  "port id-web") echo "443/tcp -> 0.0.0.0:\${FAKE_HTTPS_PORT}"; sleep "\${FAKE_PORT_DELAY:-0}"; echo "80/tcp -> 0.0.0.0:\${FAKE_HTTP_PORT}" ;;
  *RestartPolicy*)
    svc="\${*: -1}"; svc="\${svc#id-}"
    var="FAKE_POLICY_$svc"
    if [ -n "\${!var:-}" ]; then echo "\${!var}"; elif [ "$svc" = migrate ]; then echo no; else echo unless-stopped; fi ;;
  *State.Status*) echo running ;;
esac
exit 0
`;

const FAKE_CURL = `#!/usr/bin/env bash
n=$(cat "$FAKE_DIR/curl-count" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" > "$FAKE_DIR/curl-count"
case "$*" in
  *"%{http_code}"*) if [ "\${FAKE_READY_NEVER:-0}" = 1 ] || [ "$n" -lt "\${FAKE_READY_AFTER:-1}" ]; then echo 503; else echo 200; fi ;;
  *) echo '{"db":true,"ocr":true}' ;;
esac
`;

function freePort() {
  return new Promise((resolve) => {
    const srv = net.createServer();
    srv.listen(0, '127.0.0.1', () => {
      const { port } = srv.address();
      srv.close(() => resolve(port));
    });
  });
}

function writeExec(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { mode: 0o755 });
}

function cert(dir, { san = 'IP:127.0.0.1', days = 90 } = {}) {
  fs.mkdirSync(dir, { recursive: true });
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', String(days), '-subj', '/CN=unit',
    '-addext', `subjectAltName=${san}`, '-keyout', path.join(dir, 'privkey.pem'), '-out', path.join(dir, 'fullchain.pem')], { stdio: 'ignore' });
}

/** Backup completo finto di `hours` ore fa (l'unico della cartella). */
function addBackup(state, hours) {
  const name = `backup-${new Date(Date.now() - hours * 3600e3).toISOString().replace(/[-:]|\.\d+/g, '')}`;
  fs.rmSync(path.join(state, 'backups'), { recursive: true, force: true });
  fs.mkdirSync(path.join(state, 'backups', name), { recursive: true });
  for (const f of ['MANIFEST', 'SHA256SUMS', 'db.dump', 'uploads.tar.gz']) fs.writeFileSync(path.join(state, 'backups', name, f), 'x');
}

async function sandbox({ install = true, serverName = '127.0.0.1', certOpts } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'inventory-cli-test-')));
  const repo = path.join(dir, 'repo');
  fs.mkdirSync(path.join(repo, 'scripts/lib'), { recursive: true });
  fs.copyFileSync(path.join(ROOT, 'inventory'), path.join(repo, 'inventory'));
  fs.chmodSync(path.join(repo, 'inventory'), 0o755);
  fs.copyFileSync(path.join(ROOT, 'scripts/lib/lan-backup-lib.sh'), path.join(repo, 'scripts/lib/lan-backup-lib.sh'));
  for (const s of ['lan-compose.sh', 'lan-install.sh', 'lan-status.sh', 'lan-backup.sh', 'lan-restore.sh', 'lan-update.sh', 'lan-backup-macos.sh']) {
    writeExec(path.join(repo, 'scripts', s), STUB(s));
  }
  fs.writeFileSync(path.join(repo, 'scripts/lan-restore.sh'), fs.readFileSync(path.join(repo, 'scripts/lan-restore.sh'), 'utf8')
    .replace('#!/usr/bin/env bash\n', '#!/usr/bin/env bash\n#\n# Uso:\n#   scripts/lan-restore.sh [--state-dir DIR] <BACKUP|latest> MODALITÀ\n'));
  writeExec(path.join(repo, 'scripts/lan-smoke.mjs'), 'console.log("smoke " + process.argv.slice(2).join(" "));\n');
  writeExec(path.join(dir, 'bin/docker'), FAKE_DOCKER);
  writeExec(path.join(dir, 'bin/curl'), FAKE_CURL);
  // Pianificazione su macOS simulata, uguale anche in CI su Linux.
  writeExec(path.join(dir, 'bin/launchctl'), '#!/usr/bin/env bash\n[ "${FAKE_NO_SCHEDULE:-0}" = 1 ] && exit 113; exit 0\n');
  const https = await freePort();
  const http = await freePort();
  const state = path.join(dir, 'state');
  if (install) {
    fs.mkdirSync(path.join(state, 'secrets'), { recursive: true, mode: 0o700 });
    fs.chmodSync(state, 0o700);
    fs.writeFileSync(path.join(state, 'secrets/db'), 'x', { mode: 0o600 });
    fs.writeFileSync(path.join(state, 'secrets/backend'), 'x', { mode: 0o600 });
    cert(path.join(state, 'certs'), certOpts);
    fs.writeFileSync(path.join(state, 'lan.conf'), [
      'COMPOSE_PROJECT_NAME=inventory-unit',
      `LAN_STATE_DIR=${state}`,
      `LAN_SERVER_NAME=${serverName}`,
      `LAN_PUBLIC_ORIGIN=https://${serverName}:${https}`,
      `LAN_HTTPS_PORT=${https}`,
      `LAN_HTTP_PORT=${http}`,
      'LAN_BIND_ADDRESS=127.0.0.1',
      'LAN_IMAGE_TAG=v9.9.9',
      'LAN_OCR_MEMORY=3500m',
      `LAN_BACKUP_DIR=${path.join(state, 'backups')}`,
      '',
    ].join('\n'));
    addBackup(state, 1);
    fs.writeFileSync(path.join(state, 'release.current'), 'tag=v9.9.9\ncommit=0123456789abcdef\n');
  }
  const settings = path.join(dir, 'docker-settings.json');
  fs.writeFileSync(settings, '{"AutoStart": true}\n');
  const log = path.join(dir, 'calls.log');
  fs.writeFileSync(log, '');
  const run = (args, env = {}, umask = '022') => {
    const res = spawnSync('bash', ['-c', `umask ${umask}; exec "${repo}/inventory" "$@"`, 'inventory', ...args], {
      encoding: 'utf8',
      env: {
        ...process.env,
        PATH: `${path.join(dir, 'bin')}:${process.env.PATH}`,
        LAN_STATE_DIR: state,
        FAKE_LOG: log,
        FAKE_DIR: dir,
        FAKE_HTTPS_PORT: String(https),
        FAKE_HTTP_PORT: String(http),
        INVENTORY_DOCKER_SETTINGS: settings,
        LAN_OS: 'Darwin',
        LAN_AGENTS_DIR: path.join(dir, 'agents'),
        LAN_LAUNCHCTL: path.join(dir, 'bin/launchctl'),
        ...env,
      },
    });
    return { code: res.status, out: `${res.stdout}${res.stderr}` };
  };
  const calls = () => fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  const reset = () => { fs.writeFileSync(log, ''); fs.rmSync(path.join(dir, 'curl-count'), { force: true }); };
  return { dir, repo, state, https, http, run, calls, reset };
}

test('help elenca tutti i sottocomandi; comando sconosciuto → exit 2', async () => {
  const sb = await sandbox();
  const help = sb.run(['help']);
  assert.equal(help.code, 0);
  for (const c of ['start', 'stop', 'status', 'logs', 'backup', 'restore', 'update', 'doctor']) assert.match(help.out, new RegExp(`^ {2}${c}\\b`, 'm'), c);
  const none = sb.run([]);
  assert.equal(none.code, 0);
  const bad = sb.run(['deploy']);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /comando sconosciuto: deploy/);
});

test('start senza installazione → messaggio con il comando di installazione, nessun docker compose', async () => {
  const sb = await sandbox({ install: false });
  const r = sb.run(['start']);
  assert.equal(r.code, 1);
  assert.match(r.out, /nessuna installazione trovata/);
  assert.match(r.out, /\.\/inventory install --server-name/);
  assert.equal(sb.calls().filter((c) => c.startsWith('lan-compose.sh')).length, 0);
});

test('start con Docker fermo → messaggio chiaro, nessun avvio', async () => {
  const sb = await sandbox();
  const r = sb.run(['start'], { FAKE_DOCKER_DOWN: '1' });
  assert.equal(r.code, 1);
  assert.match(r.out, /Docker non è avviato|demone Docker non risponde/);
  assert.equal(sb.calls().filter((c) => c.startsWith('lan-compose.sh')).length, 0);
});

test('start: avvia lo stack, aspetta /ready e stampa URL e versione; idempotente', async () => {
  const sb = await sandbox();
  const r = sb.run(['start', '--timeout', '20'], { FAKE_READY_AFTER: '3' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, new RegExp(`URL\\s+https://127\\.0\\.0\\.1:${sb.https}/`));
  assert.match(r.out, /versione\s+v9\.9\.9 \(commit 01234567\)/);
  assert.match(r.out, /\/ready\s+\{"db":true,"ocr":true\}/);
  const ups = () => sb.calls().filter((c) => c.startsWith('lan-compose.sh') && c.includes(' up '));
  const first = ups();
  assert.deepEqual(first.map((c) => c.split(' | ')[0]), [
    `lan-compose.sh --state-dir ${sb.state} up -d --wait --wait-timeout 20 db migrate backend web`,
    `lan-compose.sh --state-dir ${sb.state} up -d ocr`,
  ]);
  assert.ok(first.every((c) => c.endsWith('umask=0022')));
  // Seconda esecuzione: stessi comandi (compose up -d non ricrea nulla), nessuna installazione.
  sb.reset();
  const again = sb.run(['start', '--timeout', '20'], { FAKE_WEB_UP: '1' });
  assert.equal(again.code, 0, again.out);
  assert.deepEqual(ups().map((c) => c.split(' | ')[0]), first.map((c) => c.split(' | ')[0]));
  assert.ok(!sb.calls().some((c) => c.startsWith('lan-install.sh --state-dir')));
});

test('start: /ready mai 200 → errore dopo il timeout con dove guardare', async () => {
  const sb = await sandbox();
  const r = sb.run(['start', '--timeout', '2'], { FAKE_READY_NEVER: '1' });
  assert.equal(r.code, 1);
  assert.match(r.out, /\/ready ha risposto '503' dopo 2 s/);
  assert.match(r.out, /\.\/inventory logs web/);
});

test('start dopo un restore interrotto a metà → non avvia nulla e dice dove sono i dati di prima', async () => {
  const sb = await sandbox();
  fs.writeFileSync(path.join(sb.state, '.restore-incomplete'), 'safety=backup-20261227T090000Z\noid_before=16384\n');
  const r = sb.run(['start']);
  assert.equal(r.code, 1);
  assert.match(r.out, /il database è incompleto.*I dati di prima sono in backup-20261227T090000Z\./);
  assert.ok(!sb.calls().some((c) => c.includes(' up ')));
});

test('start: porta occupata da un altro programma → si ferma prima di avviare', async () => {
  const sb = await sandbox();
  const srv = net.createServer().listen(sb.https, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    const r = sb.run(['start']);
    assert.equal(r.code, 1);
    assert.match(r.out, new RegExp(`porta ${sb.https} è occupata`));
    assert.match(r.out, /lsof -nP/);
    assert.ok(!sb.calls().some((c) => c.includes(' up -d')));
    // La stessa porta pubblicata dal nostro container web non è un conflitto, anche se docker
    // scrive le sue righe con calma (D65: "docker port | grep -q" con pipefail a volte falliva).
    sb.reset();
    const ours = sb.run(['start', '--timeout', '5'], { FAKE_WEB_UP: '1', FAKE_PORT_DELAY: '0.3' });
    assert.equal(ours.code, 0, ours.out);
  } finally {
    srv.close();
  }
});

test('start senza immagine OCR o con permessi da correggere: avvisa e prosegue', async () => {
  const sb = await sandbox();
  const r = sb.run(['start', '--timeout', '5'], { FAKE_NO_OCR: '1', FAKE_PERMS: '1' });
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /immagine OCR .* assente/);
  assert.match(r.out, /umask o permessi del checkout da correggere/);
  assert.ok(!sb.calls().some((c) => c.includes('up -d ocr')));
});

test('stop, status, backup e restore richiamano gli script esistenti con la cartella di stato', async () => {
  const sb = await sandbox();
  assert.equal(sb.run(['stop']).code, 0);
  assert.equal(sb.run(['status']).code, 0);
  assert.equal(sb.run(['backup', '--list']).code, 0);
  assert.equal(sb.run(['restore', 'latest', '--check']).code, 0);
  assert.deepEqual(sb.calls().filter((c) => c.startsWith('lan-') && !c.includes(' ps -q ')).map((c) => c.split(' | ')[0]), [
    `lan-compose.sh --state-dir ${sb.state} stop`,
    `lan-status.sh --state-dir ${sb.state}`,
    `lan-backup.sh --state-dir ${sb.state} --list`,
    `lan-restore.sh --state-dir ${sb.state} latest --check`,
  ]);
  const st = sb.run(['status'], { FAKE_EXIT_lan_status_sh: '1' });
  assert.equal(st.code, 1, 'status propaga l\'esito di lan-status.sh');
  const noArgs = sb.run(['restore']);
  assert.equal(noArgs.code, 2);
  assert.match(noArgs.out, /restore latest --check/);
});

test('logs: servizio e righe; servizio sconosciuto → exit 2', async () => {
  const sb = await sandbox();
  assert.equal(sb.run(['logs', 'backend', '-n', '50']).code, 0);
  assert.equal(sb.run(['logs']).code, 0);
  assert.equal(sb.run(['logs', 'ocr', '-f']).code, 0);
  assert.deepEqual(sb.calls().filter((c) => c.startsWith('lan-compose.sh')).map((c) => c.split(' | ')[0]), [
    `lan-compose.sh --state-dir ${sb.state} logs --tail 50 backend`,
    `lan-compose.sh --state-dir ${sb.state} logs --tail 100`,
    `lan-compose.sh --state-dir ${sb.state} logs --tail 100 --follow ocr`,
  ]);
  const bad = sb.run(['logs', 'postgres']);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /servizio sconosciuto: postgres/);
});

test('update: tag obbligatorio; con umask 077 della shell lo script gira comunque con 022', async () => {
  const sb = await sandbox();
  const noTag = sb.run(['update']);
  assert.equal(noTag.code, 2);
  assert.match(noTag.out, /indica il tag di rilascio/);
  const r = sb.run(['update', 'v1.2.0', '--skip-fetch'], {}, '077');
  assert.equal(r.code, 0, r.out);
  assert.deepEqual(sb.calls().filter((c) => c.startsWith('lan-update.sh')), [
    `lan-update.sh --state-dir ${sb.state} v1.2.0 --skip-fetch | umask=0022`,
  ]);
  assert.match(r.out, /URL: https:\/\/127\.0\.0\.1/);
  const failed = sb.run(['update', 'v1.3.0'], { FAKE_EXIT_lan_update_sh: '1' });
  assert.equal(failed.code, 1, 'update propaga il fallimento di lan-update.sh');
});

test('users: ogni azione richiama il comando di app.cli nel container backend; di default elenca', async () => {
  const sb = await sandbox();
  const runs = [
    [[], 'list-users'],
    [['list'], 'list-users'],
    [['add'], 'create-user'],
    [['password', 'mario@test.com'], 'set-password mario@test.com'],
    [['role', 'mario@test.com', 'operatore'], 'set-role mario@test.com operatore'],
    [['disable', 'mario@test.com'], 'disable-user mario@test.com'],
    [['enable', 'mario@test.com'], 'enable-user mario@test.com'],
  ];
  for (const [args] of runs) assert.equal(sb.run(['users', ...args]).code, 0, args.join(' '));
  assert.deepEqual(sb.calls().filter((c) => c.includes(' run ')).map((c) => c.split(' | ')[0]), runs.map(([, cli]) =>
    `lan-compose.sh --state-dir ${sb.state} run --rm --no-deps backend python -m app.cli ${cli}`));
});

test('users: azione sconosciuta, password sulla riga di comando o database fermo → nessun comando eseguito', async () => {
  const sb = await sandbox();
  const bad = sb.run(['users', 'elimina', 'mario@test.com']);
  assert.equal(bad.code, 2);
  assert.match(bad.out, /users: list, add, password, role, disable o enable/);
  const typed = sb.run(['users', 'password', 'mario@test.com', 'NuovaPass456!']);
  assert.equal(typed.code, 2);
  assert.match(typed.out, /le password non si scrivono nel comando/);
  assert.doesNotMatch(typed.out, /NuovaPass456/);
  const down = sb.run(['users', 'list'], { FAKE_DB_DOWN: '1' });
  assert.equal(down.code, 1);
  assert.match(down.out, /il database è fermo: avvia prima con \.\/inventory start/);
  assert.ok(!sb.calls().some((c) => c.includes(' run ')));
  // L'esito del comando (utente sconosciuto, ultimo admin) arriva a chi lo ha lanciato.
  assert.equal(sb.run(['users', 'disable', 'capo@test.com'], { FAKE_CLI_EXIT: '1' }).code, 1);
});

test('help stampa l\'intestazione intera: users compreso e l\'ultima riga non tagliata', async () => {
  const sb = await sandbox();
  const { out } = sb.run(['help']);
  assert.match(out, /^ {2}users \[list\|add\|password\|role\|disable\|enable\] \[utente\]$/m);
  assert.match(out, /permessi privati \(700\/600\)\.\n$/);
  assert.doesNotMatch(out, /set -euo/);
});

test('cartella di stato: --state-dir, LAN_STATE_DIR, poi il file .inventory-state', async () => {
  const sb = await sandbox();
  fs.writeFileSync(path.join(sb.repo, '.inventory-state'), `${sb.state}\n`);
  const r = sb.run(['status'], { LAN_STATE_DIR: '' });
  assert.equal(r.code, 0, r.out);
  assert.ok(sb.calls().includes(`lan-status.sh --state-dir ${sb.state} | umask=0022`));
  const other = path.join(sb.dir, 'altro');
  const opt = sb.run(['--state-dir', other, 'status']);
  assert.equal(opt.code, 1);
  assert.ok(opt.out.includes(`${other}/lan.conf non esiste`));
});

test('doctor: installazione in ordine → esito 0 con ogni sezione', async () => {
  const sb = await sandbox();
  const r = sb.run(['doctor'], { FAKE_CONTAINERS: '1' });
  assert.equal(r.code, 0, r.out);
  for (const s of ['Docker', 'Container e riavvio automatico', 'Rete e indirizzo', 'Porte', 'Umask e permessi', 'Spazio disco', 'Backup', 'Certificato']) {
    assert.ok(r.out.includes(`\n${s}\n`), s);
  }
  assert.match(r.out, /OK\s+backend\s+restart unless-stopped/);
  assert.match(r.out, /OK\s+migrate\s+restart no \(una tantum/);
  assert.match(r.out, /ATTENZIONE nome del server\s+127\.0\.0\.1: raggiungibile solo da questo computer/);
  assert.match(r.out, new RegExp(`OK\\s+porta https ${sb.https}\\s+libera`));
  assert.match(r.out, /OK\s+nome nel certificato 127\.0\.0\.1/);
  assert.match(r.out, /Esito: OK/);
});

test('doctor: restart policy, memoria, umask, permessi, porta e certificato sbagliati → problemi con la correzione', async () => {
  const sb = await sandbox({ serverName: '127.0.0.1', certOpts: { san: 'DNS:altro.invalid', days: 5 } });
  const srv = net.createServer().listen(sb.http, '127.0.0.1');
  await new Promise((r) => srv.on('listening', r));
  try {
    const r = sb.run(['doctor'], {
      FAKE_CONTAINERS: '1',
      FAKE_POLICY_backend: 'no',
      FAKE_MEM: String(3 * 1024 ** 3),
      FAKE_PERMS: '1',
    }, '077');
    assert.equal(r.code, 1, r.out);
    assert.match(r.out, /PROBLEMA\s+backend\s+restart 'no' invece di 'unless-stopped'/);
    assert.match(r.out, /PROBLEMA\s+memoria\s+3\.0 GB a Docker/);
    assert.match(r.out, /Settings > Resources > Memory/);
    assert.match(r.out, /ATTENZIONE umask della shell\s+0077/);
    assert.match(r.out, /umask 022' al profilo/);
    assert.match(r.out, /PROBLEMA\s+file del checkout/);
    assert.match(r.out, /chmod -R go\+rX/);
    assert.match(r.out, new RegExp(`PROBLEMA\\s+porta http ${sb.http}\\s+occupata`));
    assert.match(r.out, /cambia LAN_HTTP_PORT in lan\.conf/);
    assert.match(r.out, /PROBLEMA\s+scadenza\s+.*entro 14 giorni/);
    assert.match(r.out, /PROBLEMA\s+nome nel certificato il certificato non copre 127\.0\.0\.1/);
    assert.match(r.out, /Esito: [1-9]\d* problemi/);
  } finally {
    srv.close();
  }
});

test('doctor: backup vecchio e non pianificato → problemi con i comandi; copia esterna assente → avviso', async () => {
  const sb = await sandbox();
  const ok = sb.run(['doctor'], { FAKE_CONTAINERS: '1' });
  assert.match(ok.out, /OK\s+ultimo backup\s+1 ore fa/);
  assert.match(ok.out, /OK\s+pianificazione\s+attiva/);
  assert.match(ok.out, /ATTENZIONE copia esterna/);
  addBackup(sb.state, 279);
  const r = sb.run(['doctor'], { FAKE_CONTAINERS: '1', FAKE_NO_SCHEDULE: '1' });
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /PROBLEMA\s+ultimo backup\s+279 ore fa \(oltre 36\)/);
  assert.match(r.out, /PROBLEMA\s+pianificazione\s+nessun backup automatico attivo/);
  assert.match(r.out, /backup-schedule plan, poi \.\/inventory backup-schedule install/);
});

test('backup-schedule: senza argomenti solo il piano; comando sconosciuto → exit 2', async () => {
  const sb = await sandbox();
  sb.run(['backup-schedule']);
  sb.run(['backup-schedule', 'status']);
  assert.deepEqual(sb.calls().filter((c) => c.startsWith('lan-backup-macos')).map((c) => c.split(' | ')[0]), [
    `lan-backup-macos.sh --state-dir ${sb.state} plan`, `lan-backup-macos.sh --state-dir ${sb.state} status`]);
  assert.equal(sb.run(['backup-schedule', 'cancella']).code, 2);
});

test('doctor: IP del server non assegnato a questo computer → problema con cosa aggiornare', async () => {
  const sb = await sandbox({ serverName: '192.0.2.123', certOpts: { san: 'IP:192.0.2.123' } });
  const r = sb.run(['doctor']);
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /PROBLEMA\s+IP del server\s+192\.0\.2\.123 non è assegnato a questo computer/);
  assert.match(r.out, /LAN_SERVER_NAME e LAN_PUBLIC_ORIGIN/);
  assert.match(r.out, /ATTENZIONE container\s+nessun container del progetto/);
});

test('compose.yaml: restart unless-stopped su tutti i servizi tranne migrate (riavvio dopo il boot)', () => {
  const text = fs.readFileSync(path.join(ROOT, 'deploy/lan/compose.yaml'), 'utf8');
  const services = text.slice(text.indexOf('\nservices:'), text.indexOf('\nvolumes:'));
  const blocks = services.split(/\n {2}(?=[a-z][a-z0-9_-]*:\n)/).slice(1);
  const policy = Object.fromEntries(blocks.map((b) => [b.split(':')[0], (b.match(/\n {4}restart: *"?([a-z-]+)"?/) || [])[1]]));
  assert.deepEqual(Object.keys(policy).sort(), ['backend', 'db', 'migrate', 'ocr', 'web']);
  for (const s of ['db', 'backend', 'web', 'ocr']) assert.equal(policy[s], 'unless-stopped', s);
  assert.equal(policy.migrate, 'no');
});

test('./inventory è eseguibile, usa bash e non contiene costrutti di bash 4', () => {
  const file = path.join(ROOT, 'inventory');
  assert.ok(fs.statSync(file).mode & 0o111, 'bit di esecuzione');
  const text = fs.readFileSync(file, 'utf8');
  assert.match(text, /^#!\/usr\/bin\/env bash\n/);
  assert.doesNotMatch(text, /\$\{[A-Za-z_]+(\^\^|,,)\}|declare -A|mapfile|readarray/);
  assert.equal(spawnSync('bash', ['-n', file]).status, 0);
});
