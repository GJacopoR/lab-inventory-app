// Il finto OCR della CI rispetta il contratto di docs/ocr-api-contract.md nei punti usati dal backend.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { createOcrStub } from './ocrStub.mjs';

let server;
let base;
before(async () => {
  server = createOcrStub();
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => new Promise((r) => server.close(r)));

const extract = (bytes) => {
  const form = new FormData();
  form.append('file', new Blob([bytes], { type: 'image/png' }), 'prova.png');
  return fetch(`${base}/ocr/extract`, { method: 'POST', body: form });
};
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

test('health e percorsi sconosciuti', async () => {
  assert.equal((await fetch(`${base}/health`)).status, 200);
  assert.equal((await fetch(`${base}/altro`)).status, 404);
});

test('immagine completa: tre righe con tutti i campi del contratto', async () => {
  const res = await extract(Buffer.concat([Buffer.from(PNG), Buffer.from('....IEND....')]));
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.deepEqual(body.items.map((i) => [i.productName, i.quantity, i.unit]), [
    ['Olio Extravergine', 5, 'kg'], ['Branzino fresco', 10, 'kg'], ['Pomodoro', 3, 'kg'],
  ]);
  for (const key of ['rawText', 'header', 'engine', 'processingTimeMs']) assert.ok(key in body, key);
  for (const item of body.items) assert.ok('lotCode' in item && 'expiryDate' in item && 'needsReview' in item);
});

test('immagine troncata: errore come il servizio vero', async () => {
  const res = await extract(Buffer.concat([Buffer.from(PNG), Buffer.alloc(40)]));
  assert.equal(res.status, 500);
  assert.ok((await res.json()).detail);
});
