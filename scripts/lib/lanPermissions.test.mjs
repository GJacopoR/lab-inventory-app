// Permessi dei file nelle immagini LAN e controllo dell'umask nell'installer (npm run test:scripts).
// Pilota del 2026-12-13: un checkout fatto con umask 077 produceva alembic.ini 600 nell'immagine
// del backend e "migrate" falliva ("No config file 'alembic.ini' found").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Repository finto con lan-install.sh e i file del contesto di build, creati con l'umask dato. */
function fakeRepo(umask) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'lan-perms-test-')));
  const script = [
    `umask ${umask}`,
    `cd "${dir}"`,
    'mkdir -p scripts/lib backend/alembic/versions backend/app deploy/lan/nginx deploy/lan/state/secrets public src',
    `cp "${ROOT}/scripts/lan-install.sh" scripts/`,
    `cp "${ROOT}/scripts/lib/lan-backup-lib.sh" scripts/lib/`,
    'chmod u+x scripts/lan-install.sh',
    'echo "[alembic]" > backend/alembic.ini',
    'echo x > backend/alembic/env.py',
    'echo x > backend/app/main.py',
    'echo x > deploy/lan/nginx/inventory-proxy.conf',
    'echo x > public/manifest.json',
    'echo x > src/main.tsx',
    'echo x > index.html',
    // Cartella di stato di default: privata per scelta, non va segnalata.
    'chmod 700 deploy/lan/state deploy/lan/state/secrets',
    'echo s > deploy/lan/state/secrets/db && chmod 600 deploy/lan/state/secrets/db',
  ].join('\n');
  const res = spawnSync('bash', ['-c', script], { encoding: 'utf8' });
  assert.equal(res.status, 0, res.stderr);
  return dir;
}

function checkPermissions(repo, umask) {
  const res = spawnSync('bash', ['-c', `umask ${umask}; "${repo}/scripts/lan-install.sh" --check-permissions`], {
    encoding: 'utf8',
  });
  return { code: res.status, out: `${res.stdout}${res.stderr}` };
}

test('installer: checkout e umask 022 → permessi OK, cartella di stato privata ignorata', () => {
  const repo = fakeRepo('022');
  const r = checkPermissions(repo, '022');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /Permessi: umask 0022, file del checkout leggibili/);
  assert.doesNotMatch(r.out, /secrets|state/);
});

test('installer: umask 077 → avviso chiaro su umask e file privati, con il comando per correggere', () => {
  const repo = fakeRepo('077');
  const r = checkPermissions(repo, '077');
  assert.equal(r.code, 1, r.out);
  assert.match(r.out, /umask 0077 troppo restrittivo/);
  assert.match(r.out, /Imposta 'umask 022'/);
  assert.match(r.out, /file o cartelle del checkout non sono leggibili/);
  assert.ok(r.out.includes(`chmod -R go+rX "${repo}"`), r.out);
  assert.doesNotMatch(r.out, /secrets/);
});

test('installer: checkout privato con umask corretto → avvisa solo sui file; dopo chmod è OK', () => {
  const repo = fakeRepo('077');
  const r = checkPermissions(repo, '022');
  assert.equal(r.code, 1);
  assert.doesNotMatch(r.out, /troppo restrittivo/);
  assert.match(r.out, /non sono leggibili/);
  spawnSync('chmod', ['-R', 'go+rX', repo]);
  const after = checkPermissions(repo, '022');
  assert.equal(after.code, 0, after.out);
});

test('installer: il controllo dei permessi è nei prerequisiti e non blocca l\'installazione', () => {
  const text = fs.readFileSync(path.join(ROOT, 'scripts/lan-install.sh'), 'utf8');
  const prereq = text.indexOf('# --- 1. Prerequisiti');
  const call = text.indexOf('check_permissions || true');
  assert.ok(prereq > 0 && call > prereq, 'check_permissions || true dopo i prerequisiti');
});

test('Dockerfile: permessi espliciti dopo le COPY dal checkout, prima di USER app', () => {
  const backend = fs.readFileSync(path.join(ROOT, 'deploy/lan/backend.Dockerfile'), 'utf8');
  const chmod = backend.indexOf('RUN chmod -R u=rwX,go=rX /app/alembic.ini /app/alembic /app/app');
  assert.ok(chmod > backend.indexOf('COPY app ./app'), 'chmod dopo COPY app');
  assert.ok(chmod < backend.indexOf('USER app'), 'chmod prima di USER app');

  const web = fs.readFileSync(path.join(ROOT, 'deploy/lan/web.Dockerfile'), 'utf8');
  const webChmod = web.indexOf('RUN chmod -R u=rwX,go=rX /usr/share/nginx/html');
  assert.ok(webChmod > web.indexOf('COPY --from=build /src/dist /usr/share/nginx/html'), 'chmod dopo la copia di dist');
  for (const p of ['/etc/nginx/conf.d/inventory-limits.conf', '/etc/nginx/snippets', '/etc/nginx/templates']) {
    assert.ok(web.slice(webChmod).includes(p), `chmod copre ${p}`);
  }
});
