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
vi.mock('./db', () => ({
  db: {
    documents: {
      toArray: vi.fn(),
      get: vi.fn(),
      put: vi.fn(),
      delete: vi.fn(),
      clear: vi.fn(),
      bulkAdd: vi.fn(),
    },
    transaction: vi.fn(),
  },
}));

import apiClient from '../api/client';
import { db } from './db';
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
const mockDocsToArray = vi.mocked(db.documents.toArray);
const mockDocsGet = vi.mocked(db.documents.get);
const mockDocsPut = vi.mocked(db.documents.put);
const mockDocsDelete = vi.mocked(db.documents.delete);
const mockDocsClear = vi.mocked(db.documents.clear);
const mockDocsBulkAdd = vi.mocked(db.documents.bulkAdd);
const mockTransaction = vi.mocked(db.transaction);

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
  (mockTransaction as any).mockImplementation(async (..._args: any[]) => {
    const fn = _args[_args.length - 1];
    if (typeof fn === 'function') await fn();
  });
});

afterEach(() => {
  localStorageMock.clear();
});

describe('documentRepository backend', () => {
  it('listDocumentsFromBackend fetches and caches documents', async () => {
    mockGet.mockResolvedValue({ data: [doc1, doc2] } as any);
    mockDocsToArray.mockResolvedValue([]);

    const items = await listDocumentsFromBackend();

    expect(mockGet).toHaveBeenCalledWith('/documents', { params: {} });
    expect(items).toHaveLength(2);
    expect(items[0].file_name).toBe('Documento 1.pdf');
    expect(mockDocsBulkAdd).toHaveBeenCalled();
  });

  it('getDocumentFromBackend fetches single document and caches it', async () => {
    mockGet.mockResolvedValue({ data: doc1 } as any);

    const doc = await getDocumentFromBackend(1);

    expect(mockGet).toHaveBeenCalledWith('/documents/1');
    expect(doc.id).toBe(1);
    expect(mockDocsPut).toHaveBeenCalled();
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
    expect(mockDocsPut).toHaveBeenCalled();
  });

  it('createDocumentBackend does not touch Dexie on API error', async () => {
    const input: DocumentCreateInput = { file_name: 'Errore.pdf' };
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(createDocumentBackend(input)).rejects.toThrow('API down');
    expect(mockDocsPut).not.toHaveBeenCalled();
  });

  it('updateDocumentBackend writes through API then cache', async () => {
    mockPatch.mockResolvedValue({ data: { ...doc1, file_name: 'Aggiornato.pdf' } } as any);

    const doc = await updateDocumentBackend(1, { file_name: 'Aggiornato.pdf' });

    expect(mockPatch).toHaveBeenCalledWith('/documents/1', {
      file_name: 'Aggiornato.pdf',
      status: undefined,
    });
    expect(doc.file_name).toBe('Aggiornato.pdf');
    expect(mockDocsPut).toHaveBeenCalled();
  });

  it('deleteDocumentBackend deletes via API then cache', async () => {
    mockDelete.mockResolvedValue({} as any);

    await deleteDocumentBackend(1);

    expect(mockDelete).toHaveBeenCalledWith('/documents/1');
    expect(mockDocsDelete).toHaveBeenCalledWith('1');
  });

  it('listDocumentsFromBackend forwards search and filters', async () => {
    mockGet.mockResolvedValue({ data: [] } as any);
    mockDocsToArray.mockResolvedValue([]);

    await listDocumentsFromBackend({ search: 'Documento', skip: 0, limit: 10 });

    expect(mockGet).toHaveBeenCalledWith('/documents', {
      params: { search: 'Documento', skip: 0, limit: 10 },
    });
  });
});

describe('documentRepository cache', () => {
  it('listDocumentsFromCache maps Dexie rows', async () => {
    mockDocsToArray.mockResolvedValue([
      { id: '1', fileName: 'Documento 1.pdf', status: 'saved', createdAt: '2026-01-01', updatedAt: '2026-01-01' },
    ] as any);

    const items = await listDocumentsFromCache();

    expect(items).toHaveLength(1);
    expect(items[0].id).toBe(1);
    expect(items[0].file_name).toBe('Documento 1.pdf');
    expect(items[0].status).toBe('saved');
  });

  it('getDocumentFromCache returns undefined when missing', async () => {
    mockDocsGet.mockResolvedValue(undefined);

    const doc = await getDocumentFromCache(999);

    expect(doc).toBeUndefined();
  });

  it('getDocumentFromCache maps Dexie row', async () => {
    mockDocsGet.mockResolvedValue({
      id: '1',
      fileName: 'Documento 1.pdf',
      status: 'saved',
      createdAt: '2026-01-01',
      updatedAt: '2026-01-01',
    } as any);

    const doc = await getDocumentFromCache(1);

    expect(doc).toBeDefined();
    expect(doc!.id).toBe(1);
    expect(doc!.file_name).toBe('Documento 1.pdf');
  });
});

describe('documentRepository upload', () => {
  const testFile = new File(['dummy pdf content'], 'documento.pdf', { type: 'application/pdf' });

  it('uploadDocumentBackend posts multipart form data and caches result', async () => {
    const uploaded = { ...doc1, id: 99, file_name: 'documento.pdf', status: 'saved' };
    mockPost.mockResolvedValue({ data: uploaded } as any);
    mockDocsToArray.mockResolvedValue([]);

    const doc = await uploadDocumentBackend(testFile);

    // FormData body expected (not JSON).
    expect(mockPost).toHaveBeenCalledWith(
      '/documents/upload',
      expect.any(FormData),
      { headers: { 'Content-Type': undefined } },
    );
    expect(doc.id).toBe(99);
    expect(doc.file_name).toBe('documento.pdf');
    expect(mockDocsPut).toHaveBeenCalled();
  });

  it('uploadDocumentBackend does not touch Dexie on API error', async () => {
    mockPost.mockRejectedValue(new Error('API down') as any);

    await expect(uploadDocumentBackend(testFile)).rejects.toThrow('API down');
    expect(mockDocsPut).not.toHaveBeenCalled();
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
