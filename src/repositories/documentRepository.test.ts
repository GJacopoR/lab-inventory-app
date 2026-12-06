import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { DocumentDto, DocumentListItem, DocumentCreateInput } from '../models';

// Mock localStorage
const localStorageMock = (() => {
  let store: Record<string, string> = {};
  return {
    getItem: vi.fn((key: string) => store[key] ?? null),
    setItem: vi.fn((key: string, value: string) => { store[key] = value; }),
    removeItem: vi.fn((key: string) => { delete store[key]; }),
    clear: vi.fn(() => { store = {}; }),
  };
})();
Object.defineProperty(globalThis, 'localStorage', { value: localStorageMock, writable: true });

// Mock API client and DB
vi.mock('../api/client', () => ({
  default: {
    get: vi.fn(),
    post: vi.fn(),
    patch: vi.fn(),
    delete: vi.fn(),
  },
}));
vi.mock('./db', async () => {
  const { createFakeDb } = await import('../test/fakeDexie');
  return { db: createFakeDb(['cache_documents', 'documents']) };
});

import apiClient from '../api/client';
import { db } from './db';
import { resetFakeDb, type FakeDb, type FakeTable } from '../test/fakeDexie';
import {
  listDocumentsFromBackend,
  getDocumentFromBackend,
  createDocumentBackend,
  updateDocumentBackend,
  deleteDocumentBackend,
  uploadDocumentBackend,
  listDocumentsFromCache,
  getDocumentFromCache,
} from './documentRepository';

const mockGet = vi.mocked(apiClient.get);
const mockPost = vi.mocked(apiClient.post);
const mockPatch = vi.mocked(apiClient.patch);
const mockDelete = vi.mocked(apiClient.delete);
const fakeDb = db as unknown as FakeDb;
const cache = fakeDb.cache_documents as FakeTable;
const legacy = fakeDb.documents as FakeTable;

const doc1 = {
  id: 1,
  file_name: 'Documento 1.pdf',
  status: 'saved',
  created_at: '2026-01-01T00:00:00Z',
  updated_at: '2026-01-01T00:00:00Z',
};
const doc2 = {
  id: 2,
  file_name: 'Documento 2.pdf',
  status: 'draft',
  created_at: '2026-01-02T00:00:00Z',
  updated_at: '2026-01-02T00:00:00Z',
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorageMock.clear();
  resetFakeDb(fakeDb);
});

afterEach(() => {
  localStorageMock.clear();
});

describe('documentRepository backend', () => {
  it('listDocumentsFromBackend fetches and caches documents', async () => {
    mockGet.mockResolvedValue({ data: [doc1, doc2] } as any);

    const items = await listDocumentsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/documents', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].file_name).toBe('Documento 1.pdf');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('getDocumentFromBackend fetches single document and caches it', async () => {
    mockGet.mockResolvedValue({ data: doc1 } as any);

    const doc = await getDocumentFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/documents/1');
    expect(doc.id).toBe(1);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createDocumentBackend writes through API then cache', async () => {
    const input: DocumentCreateInput = { file_name: 'Nuovo Documento.pdf' };
    mockPost.mockResolvedValue({ data: { ...doc1, id: 99, file_name: 'Nuovo Documento.pdf' } } as any);

    const doc = await createDocumentBackend(input);

    expect(mockPost).toHaveBeenCalledWith('/documents', {
      file_name: 'Nuovo Documento.pdf',
      status: undefined,
    });
    expect(doc.id).toBe(99);
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('createDocumentBackend does not touch Dexie on API error', async () => {
    const input: DocumentCreateInput = { file_name: 'Errore.pdf' };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createDocumentBackend(input)).rejects.toThrow('API down');
    expect(cache.bulkPut).not.toHaveBeenCalled();
  });

  it('updateDocumentBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...doc1, file_name: 'Aggiornato.pdf' } } as any);

    const doc = await updateDocumentBackend(1, { file_name: 'Aggiornato.pdf' });

    expect(mockPatch).toHaveBeenCalledWith('/documents/1', {
      file_name: 'Aggiornato.pdf',
      status: undefined,
    });
    expect(doc.file_name).toBe('Aggiornato.pdf');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('deleteDocumentBackend deletes via API then cache', async () => {
    mockDelete.mockResolvedValue({} as any);

    await deleteDocumentBackend(1);

    expect(mockDelete).toHaveBeenCalledWith('/documents/1');
    expect(cache.delete).toHaveBeenCalledWith(1);
  });

  it('listDocumentsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);

    await listDocumentsFromBackend({ search: 'Documento', skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/documents', {
      params: { search: 'Documento', skip: 0, limit: 10 },
    });
  });
});

describe('documentRepository cache', () => {
  it('listDocumentsFromCache reads the cache_documents table, not the legacy one', async () => {
    cache.seed([{ id: 1, file_name: 'Documento 1.pdf', status: 'saved', created_at: '2026-01-01', updated_at: '2026-01-01' }]);
    legacy.seed([{ id: 'legacy-uuid-1', fileName: 'vecchio.pdf', status: 'saved', createdAt: '2025-01-01', fileData: '', rawText: '', extractedFields: { header: {}, items: [] } }]);

    const items = await listDocumentsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].file_name).toBe('Documento 1.pdf');
  });

  it('getDocumentFromCache returns undefined when missing', async () => {
    expect(await getDocumentFromCache(999)).toBeUndefined();
  });

  it('getDocumentFromCache returns the cached row', async () => {
    cache.seed([{ id: 1, file_name: 'Documento 1.pdf', status: 'saved', created_at: '2026-01-01', updated_at: '2026-01-01' }]);

    const row = await getDocumentFromCache(1);

    expect(row).toBeDefined();
    expect(row!.id).toBe(1);
    expect(row!.file_name).toBe('Documento 1.pdf');
  });
});

describe('documentRepository upload', () => {
  const testFile = new File(['dummy pdf content'], 'documento.pdf', { type: 'application/pdf' });

  it('uploadDocumentBackend posts multipart form data and caches result', async () => {
    const uploaded = { ...doc1, id: 99, file_name: 'documento.pdf', status: 'saved' };
    mockPost.mockResolvedValue({ data: uploaded } as any);

    const doc = await uploadDocumentBackend(testFile);

    // FormData body expected (not JSON).
    expect(mockPost).toHaveBeenCalledWith(
      '/documents/upload',
      expect.any(FormData),
      { headers: { 'Content-Type': undefined } },
    );
    expect(doc.id).toBe(99);
    expect(doc.file_name).toBe('documento.pdf');
    expect(cache.bulkPut).toHaveBeenCalled();
  });

  it('uploadDocumentBackend does not touch Dexie on API error', async () => {
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(uploadDocumentBackend(testFile)).rejects.toThrow('API down');
    expect(cache.bulkPut).not.toHaveBeenCalled();
  });

  it('uploadDocumentBackend uploads image/png', async () => {
    const pngFile = new File(['png content'], 'immagine.png', { type: 'image/png' });
    mockPost.mockResolvedValue({ data: { ...doc1, id: 100, file_name: 'immagine.png' } } as any);

    await uploadDocumentBackend(pngFile);

    expect(mockPost).toHaveBeenCalledWith(
      '/documents/upload',
      expect.any(FormData),
      { headers: { 'Content-Type': undefined } },
    );
  });

  it('uploadDocumentBackend uploads image/jpeg', async () => {
    const jpgFile = new File(['jpeg content'], 'foto.jpeg', { type: 'image/jpeg' });
    mockPost.mockResolvedValue({ data: { ...doc1, id: 101, file_name: 'foto.jpeg' } } as any);

    await uploadDocumentBackend(jpgFile);

    expect(mockPost).toHaveBeenCalledWith(
      '/documents/upload',
      expect.any(FormData),
      { headers: { 'Content-Type': undefined } },
    );
  });
});

describe('documentRepository cache safety (audit D05)', () => {
  const backendRow = (id: number) => ({ id: id, file_name: `D-${id}.pdf`, status: 'saved', created_at: '2026-01-01', updated_at: '2026-01-01' });

  it('a full list never touches the legacy documents table and never calls clear()', async () => {
    legacy.seed([{ id: 'legacy-uuid-1', fileName: 'vecchio.pdf', status: 'saved', createdAt: '2025-01-01', fileData: '', rawText: '', extractedFields: { header: {}, items: [] } }]);
    mockGet.mockResolvedValue({ data: [{ id: 1, file_name: 'D-1.pdf', status: 'saved', created_at: '2026-01-01', updated_at: '2026-01-01' }, { id: 2, file_name: 'D-2.pdf', status: 'saved', created_at: '2026-01-01', updated_at: '2026-01-01' }] } as any);

    await listDocumentsFromBackend({ fetchAll: true });

    expect(legacy.rows.size).toBe(1);
    expect(legacy.rows.get('legacy-uuid-1')).toBeDefined();
    expect(legacy.clear).not.toHaveBeenCalled();
    expect(legacy.bulkAdd).not.toHaveBeenCalled();
    expect(legacy.put).not.toHaveBeenCalled();
    expect(cache.clear).not.toHaveBeenCalled();
    expect(cache.rows.size).toBe(2);
  });

  it('a full list reads every page (limit 100) so the cache equals the backend total', async () => {
    const all = Array.from({ length: 230 }, (_, i) => backendRow(i + 1));
    mockGet.mockImplementation(async (_url: string, cfg?: any) => {
      const { skip, limit } = cfg.params;
      return { data: all.slice(skip, skip + limit) } as any;
    });

    const items = await listDocumentsFromBackend({ fetchAll: true });

    expect(items).toHaveLength(230);
    expect(mockGet).toHaveBeenCalledTimes(3);
    expect(mockGet.mock.calls.map((c: any[]) => c[1].params.skip)).toEqual([0, 100, 200]);
    expect(cache.rows.size).toBe(230);
  });

  it('a full list removes cached rows deleted in the backend and keeps the others', async () => {
    cache.seed([backendRow(1), backendRow(2), backendRow(3)]);
    mockGet.mockResolvedValue({ data: [backendRow(1), backendRow(3), backendRow(4)] } as any);

    await listDocumentsFromBackend({ fetchAll: true });

    expect([...cache.rows.keys()].sort()).toEqual([1, 3, 4]);
  });

  it('a filtered list only upserts: rows outside the filter stay in the cache', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2), backendRow(5)] } as any);

    await listDocumentsFromBackend({ fetchAll: true, search: 'D-' });

    expect([...cache.rows.keys()].sort()).toEqual([1, 2, 5]);
    expect(cache.bulkDelete).not.toHaveBeenCalled();
  });

  it('a single explicit page only upserts', async () => {
    cache.seed([backendRow(1), backendRow(2)]);
    mockGet.mockResolvedValue({ data: [backendRow(2)] } as any);

    await listDocumentsFromBackend({ skip: 0, limit: 1 });

    expect(mockGet).toHaveBeenCalledTimes(1);
    expect([...cache.rows.keys()].sort()).toEqual([1, 2]);
  });
});
