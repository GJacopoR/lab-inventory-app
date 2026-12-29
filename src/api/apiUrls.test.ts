// Verifica degli URL FINALI risolti da apiClient (audit D02: niente /api/v1/api/v1).
// Usa l'istanza axios reale con un adapter che cattura la richiesta invece di andare in rete.
import fs from 'fs';
import path from 'path';
import axios, { type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Dexie non serve: un proxy concatenabile e "awaitable" che risolve a [] per ogni tabella/metodo.
vi.mock('../repositories/db', () => {
  const chain: any = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? (resolve: (v: unknown) => void) => resolve([]) : chain),
    apply: () => chain,
  });
  return { db: chain, default: chain };
});

import apiClient, { API_BASE_URL, apiUrl } from './client';
import { listSuppliersFromBackend, getSupplierFromBackend, deleteSupplierBackend } from '../repositories/supplierRepository';
import { listLotsFromBackend, getLotFromBackend, createLotBackend, deleteLotBackend } from '../repositories/lotRepository';
import {
  listMovementsFromBackend,
  getMovementFromBackend,
  createMovementBackend,
  voidMovementBackend,
  getStockFromBackend,
} from '../repositories/movementRepository';
import { listProductsFromBackend, getProductFromBackend } from '../repositories/productRepository';
import { listDocumentsFromBackend, getDocumentFromBackend } from '../repositories/documentRepository';
import { getOcrResult, getReview } from '../repositories/documentOcrRepository';
import { getStockByDocument } from '../repositories/inventoryRepository';
import { listInventoryFromBackend, getInventoryDetailFromBackend } from '../repositories/inventoryBackendRepository';
import { runMigration } from '../repositories/migrationRepository';

const ENTITY = {
  id: 1,
  name: 'x',
  product_id: 1,
  lot_id: null,
  supplier_id: null,
  lot_number: 'L1',
  quantity: 1,
  type: 'IN',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};

let captured: string[] = [];
const originalAdapter = apiClient.defaults.adapter;
const originalBase = apiClient.defaults.baseURL;

const captureAdapter: AxiosAdapter = async (config: InternalAxiosRequestConfig) => {
  captured.push(`${(config.method || 'get').toUpperCase()} ${axios.getUri(config)}`);
  const isList = (config.method || 'get') === 'get' && !/\/\d+(\/|$)|\/stock|\/ocr\/result|\/review/.test(config.url || '');
  return { data: isList ? [] : ENTITY, status: 200, statusText: 'OK', headers: {}, config };
};

async function exerciseAllRepositories() {
  await listSuppliersFromBackend();
  await getSupplierFromBackend(1);
  await deleteSupplierBackend(1);
  await listLotsFromBackend({ product_id: 2 });
  await getLotFromBackend(1);
  await createLotBackend({ product_id: 1, lot_number: 'L1', quantity: 1 } as any);
  await deleteLotBackend(1);
  await listMovementsFromBackend({ product_id: 2 });
  await getMovementFromBackend(1);
  await createMovementBackend({ product_id: 1, type: 'IN', quantity: 1 } as any);
  await voidMovementBackend(1, 'errore');
  await getStockFromBackend({ product_id: 2 });
  await listProductsFromBackend();
  await getProductFromBackend(1);
  await listDocumentsFromBackend();
  await getDocumentFromBackend(1);
  await getOcrResult(1).catch(() => undefined);
  await getReview(1).catch(() => undefined);
  await getStockByDocument('7');
  await listInventoryFromBackend({ search: 'x' });
  await getInventoryDetailFromBackend(1);
  await runMigration();
}

describe.each([
  ['default same-origin base', '/api/v1'],
  ['absolute E2E base', 'http://localhost:8010/api/v1'],
])('apiClient final URLs (%s)', (_label, base) => {
  beforeEach(() => {
    captured = [];
    apiClient.defaults.adapter = captureAdapter;
    apiClient.defaults.baseURL = base;
  });
  afterEach(() => {
    apiClient.defaults.adapter = originalAdapter;
    apiClient.defaults.baseURL = originalBase;
  });

  it('every repository call resolves to exactly one /api/v1 prefix', async () => {
    await exerciseAllRepositories();
    expect(captured.length).toBeGreaterThan(15);
    for (const req of captured) {
      expect(req, req).not.toContain('/api/v1/api/v1');
      expect(req.split(' ')[1].startsWith(`${base}/`), req).toBe(true);
    }
  });

  it('resolves the expected endpoints', async () => {
    await exerciseAllRepositories();
    const expected = [
      `GET ${base}/suppliers`,
      `GET ${base}/suppliers/1`,
      `DELETE ${base}/suppliers/1`,
      `GET ${base}/lots?product_id=2`,
      `GET ${base}/lots/1`,
      `POST ${base}/lots`,
      `DELETE ${base}/lots/1`,
      `GET ${base}/movements?product_id=2`,
      `GET ${base}/movements/1`,
      `POST ${base}/movements`,
      `POST ${base}/movements/1/void`,
      `GET ${base}/movements/stock?product_id=2`,
      `GET ${base}/products`,
      `GET ${base}/products/1`,
      `GET ${base}/documents`,
      `GET ${base}/documents/1`,
      `GET ${base}/documents/1/ocr/result`,
      `GET ${base}/documents/1/review`,
      `GET ${base}/movements/stock-by-document?document_id=7`,
      `GET ${base}/inventory?search=x&skip=0&limit=50`,
      `GET ${base}/inventory/1`,
    ];
    for (const e of expected) expect(captured, e).toContain(e);
    // La migrazione legge fornitori e prodotti dal backend.
    expect(captured.some((r) => r.startsWith(`GET ${base}/suppliers?`))).toBe(true);
    expect(captured.some((r) => r.startsWith(`GET ${base}/products?`))).toBe(true);
  });
});

describe('API base helpers', () => {
  it('default base includes the version prefix once', () => {
    expect(API_BASE_URL).toBe('/api/v1');
    expect(apiUrl('/documents/3/file')).toBe('/api/v1/documents/3/file');
    expect(apiUrl('documents/3/file')).toBe('/api/v1/documents/3/file');
  });
});

describe('static guard: no hard-coded /api prefix in API paths', () => {
  const ROOT = path.resolve(process.cwd(), 'src');
  const DIRS = ['repositories', 'pages', 'hooks', 'components', 'auth', 'api'];
  // client.ts definisce la base (`/api/v1`): unica eccezione ammessa.
  const ALLOWED = new Set([path.join(ROOT, 'api', 'client.ts')]);
  // Letterale stringa/template che inizia con /api seguito da / o dalla fine.
  const API_LITERAL = /(['"`])\/api(?:\/|\1)/;

  function sourceFiles(dir: string): string[] {
    if (!fs.existsSync(dir)) return [];
    return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      const p = path.join(dir, d.name);
      if (d.isDirectory()) return sourceFiles(p);
      return /\.(ts|tsx)$/.test(d.name) && !/\.test\.(ts|tsx)$/.test(d.name) ? [p] : [];
    });
  }

  it('repositories, pages, hooks and components use paths relative to apiClient baseURL', () => {
    const offenders: string[] = [];
    for (const file of DIRS.flatMap((d) => sourceFiles(path.join(ROOT, d)))) {
      if (ALLOWED.has(file)) continue;
      fs.readFileSync(file, 'utf8')
        .split('\n')
        .forEach((line, i) => {
          const code = line.replace(/\/\/.*$/, '').trim();
          if (code.startsWith('*') || code.startsWith('/*')) return;
          if (API_LITERAL.test(code)) offenders.push(`${path.relative(ROOT, file)}:${i + 1}: ${code}`);
        });
    }
    expect(offenders, `Path con prefisso /api: usa path relativi alla baseURL\n${offenders.join('\n')}`).toEqual([]);
  });

  it('the guard catches a hard-coded prefix', () => {
    expect(API_LITERAL.test("const API_BASE = '/api/v1/lots';")).toBe(true);
    expect(API_LITERAL.test('fetch(`/api/v1/movements/stock`)')).toBe(true);
    expect(API_LITERAL.test("const API_BASE = '/lots';")).toBe(false);
  });
});
