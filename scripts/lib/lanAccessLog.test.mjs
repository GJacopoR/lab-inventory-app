// Righe di accesso di nginx (D26, npm run test:scripts): data, durata e identificativo della
// richiesta; niente query string, IP o browser. La sintassi la controlla nginx -t in CI.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
const TEMPLATE = read('deploy/lan/nginx/inventory.conf.template');
const HOST = read('nginx/inventory.conf');

const logFormat = (src) => src.match(/^log_format inventory ([\s\S]*?);$/m)[1];

test('nginx: formato delle righe di accesso, uguale nel rilascio LAN e sull’host', () => {
  const format = logFormat(TEMPLATE);
  assert.equal(logFormat(HOST), format);
  for (const v of ['$time_iso8601', '$status', '$request_time', '$upstream_response_time', '$request_id', '$inventory_log_path']) {
    assert.ok(format.includes(v), v);
  }
  // $request e $request_uri portano la query string (nomi cercati); gli altri sono dati della persona.
  assert.doesNotMatch(format, /\$(request|request_uri|args|query_string|remote_addr|remote_user|http_\w+)(?!\w)/);
});

test('nginx: il percorso scritto nei log si ferma prima della query string', () => {
  for (const src of [TEMPLATE, HOST]) {
    const re = src.match(/^map \$request_uri \$inventory_log_path \{\n\s*~(\S+) \$inventory_path;\n\}/m);
    assert.ok(re, 'map del percorso attesa');
    const at = (uri) => uri.match(new RegExp(re[1])).groups.inventory_path;
    assert.equal(at('/api/v1/suppliers?search=Mario%20Rossi&limit=5'), '/api/v1/suppliers');
    assert.equal(at('/recipes'), '/recipes');
  }
});

test('nginx: ogni server usa il formato e ogni inoltro al backend porta X-Request-ID', () => {
  for (const src of [TEMPLATE, HOST]) {
    const servers = src.split(/^server \{$/m).slice(1);
    assert.equal(servers.length, 2);
    for (const s of servers) assert.match(s, /^ {4}access_log \/var\/log\/nginx\/access\.log inventory;$/m);
  }
  assert.match(read('deploy/lan/nginx/inventory-proxy.conf'), /^proxy_set_header X-Request-ID \$request_id;$/m);
  const count = (s) => HOST.split(s).length - 1;
  assert.equal(count('proxy_set_header X-Request-ID $request_id;'), count('proxy_pass http://inventory_backend;'));
});
