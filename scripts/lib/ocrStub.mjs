/**
 * Finto servizio OCR per la CI: stesso contratto di invapp-ocr-service (docs/ocr-api-contract.md),
 * risposta fissa. L'immagine vera (PaddleOCR, alcuni GB) esiste solo sul computer del laboratorio:
 * la lettura reale resta provata in locale da `npm run e2e:verify`.
 *
 * - GET /health → 200.
 * - POST /ocr/extract → 200 con le tre righe della fattura sintetica degli spec (olio, branzino,
 *   pomodoro) se il file è un'immagine o un PDF completo, altrimenti 500 come il servizio vero.
 */
import http from 'node:http';
import { pathToFileURL } from 'node:url';

const has = (buf, bytes) => buf.includes(Buffer.from(bytes));

/** File completo: inizio e fine del formato presenti nel corpo multipart. */
export function isReadable(body) {
  const png = has(body, [0x89, 0x50, 0x4e, 0x47]) && body.includes('IEND');
  const jpeg = has(body, [0xff, 0xd8, 0xff]) && has(body, [0xff, 0xd9]);
  const pdf = body.includes('%PDF-') && body.includes('%%EOF');
  return png || jpeg || pdf;
}

const line = (n, productName, quantity, lotCode, expiryDate) => ({
  id: `item-${n}`,
  productName,
  quantity,
  unit: 'kg',
  lotCode,
  lotCodeSource: 'item',
  lotCodeNeedsReview: false,
  suggestedLotCode: null,
  suggestedLotCodeSource: null,
  expiryDate,
  notes: null,
  confidence: 'high',
  needsReview: false,
  reviewReasons: null,
  reviewCodes: null,
  reviewMessages: null,
});

export function extractResponse() {
  return {
    rawText: 'FATTURA E2E\nFornitore: Fornitore Test\nData: 2027-12-01\n',
    header: {
      documentNumber: null,
      documentDate: '2027-12-01',
      supplierName: 'Fornitore Test',
      supplierConfidence: 'high',
      supplierNeedsReview: false,
      supplierSource: 'explicit',
      recipientName: null,
      recipientConfidence: null,
      documentLotCode: null,
      documentLotCodeSource: null,
      documentLotCodeNeedsReview: false,
      notes: null,
      needsReview: false,
    },
    items: [
      line(1, 'Olio Extravergine', 5, 'LOT-001', '2028-01-01'),
      line(2, 'Branzino fresco', 10, 'LOT-002', '2028-02-01'),
      line(3, 'Pomodoro', 3, 'LOT-003', '2028-03-01'),
    ],
    engine: 'paddleocr',
    processingTimeMs: 1,
  };
}

export function createOcrStub() {
  const send = (res, status, body) => {
    res.writeHead(status, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  return http.createServer((req, res) => {
    if (req.method === 'GET' && req.url === '/health') return send(res, 200, { status: 'ok' });
    if (req.method !== 'POST' || req.url !== '/ocr/extract') return send(res, 404, { detail: 'Not Found' });
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () =>
      isReadable(Buffer.concat(chunks))
        ? send(res, 200, extractResponse())
        : send(res, 500, { detail: 'Errore durante l\'elaborazione OCR' }));
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.argv[2] || 8008);
  createOcrStub().listen(port, '127.0.0.1', () => console.log(`OCR finto in ascolto su 127.0.0.1:${port}`));
}
