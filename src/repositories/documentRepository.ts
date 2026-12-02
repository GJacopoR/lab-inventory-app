/**
 * Repository for Document entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is read-through cache.
 * All write operations go through the REST API and update the local cache only on success.
 */
import apiClient from '../api/client';
import { db } from './db';
import { genId } from './inventoryRepository';
import type { DocumentDto, DocumentListItem, DocumentCreateInput } from '../models';
import type { Document } from '../domain/documentTypes';

const API_BASE = '/documents';

/** Map backend DocumentResponse to frontend DocumentDto. */
function mapDocument(data: any): DocumentDto {
  return {
    id: data.id,
    file_name: data.file_name,
    status: data.status,
    created_at: data.created_at,
    updated_at: data.updated_at,
    stored_filename: data.stored_filename,
    storage_path: data.storage_path,
    mime_type: data.mime_type,
    file_size: data.file_size,
    file_hash: data.file_hash,
  };
}

/** Map backend DocumentListItem to frontend DocumentListItem. */
function mapDocumentListItem(data: any): DocumentListItem {
  return {
    id: data.id,
    file_name: data.file_name,
    status: data.status,
    created_at: data.created_at,
    updated_at: data.updated_at,
    stored_filename: data.stored_filename,
    storage_path: data.storage_path,
    mime_type: data.mime_type,
    file_size: data.file_size,
    file_hash: data.file_hash,
  };
}

/** Sync a single document from backend into IndexedDB cache. */
async function cacheDocument(doc: DocumentListItem): Promise<void> {
  await db.documents.put({
    id: String(doc.id),
    fileName: doc.file_name,
    status: doc.status as 'draft' | 'saved' | 'uploaded' | 'processed' | 'error',
    createdAt: doc.created_at ?? '',
    updatedAt: doc.updated_at ?? '',
  } as any);
}

/** Sync multiple documents from backend into IndexedDB cache. */
async function cacheDocuments(docs: DocumentListItem[]): Promise<void> {
  await db.transaction('rw', db.documents, async () => {
    await db.documents.clear();
    await db.documents.bulkAdd(
      docs.map((d) => ({
        id: String(d.id),
        fileName: d.file_name,
        status: d.status as 'draft' | 'saved' | 'uploaded' | 'processed' | 'error',
        createdAt: d.created_at ?? '',
        updatedAt: d.updated_at ?? '',
        fileData: '',
        rawText: '',
        extractedFields: { header: {}, items: [] },
      }))
    );
  });
}

/** List documents from backend and refresh the local cache. */
export async function listDocumentsFromBackend(
  filter?: { search?: string; skip?: number; limit?: number; fetchAll?: boolean }
): Promise<DocumentListItem[]> {
  if (filter?.fetchAll) {
    return listAllDocumentsFromBackend(filter?.search);
  }

  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.skip !== undefined) params.skip = filter.skip;
  if (filter?.limit !== undefined) params.limit = filter.limit;

  const response = await apiClient.get<DocumentListItem[]>(API_BASE, { params });
  const items = response.data.map(mapDocumentListItem);
  await cacheDocuments(items);
  return items;
}

/** List ALL documents from backend using manual pagination (backend caps limit at 100). */
async function listAllDocumentsFromBackend(search?: string): Promise<DocumentListItem[]> {
  const allItems: DocumentListItem[] = [];
  let skip = 0;
  const limit = 100;

  while (true) {
    const params: Record<string, string | number> = {};
    if (search) params.search = search;
    params.skip = skip;
    params.limit = limit;

    const response = await apiClient.get<DocumentListItem[]>(API_BASE, { params });
    const batch = response.data.map(mapDocumentListItem);
    allItems.push(...batch);

    if (batch.length < limit) break;
    skip += limit;
  }

  await cacheDocuments(allItems);
  return allItems;
}

/** Get a single document from backend and update the local cache. */
export async function getDocumentFromBackend(id: number): Promise<DocumentDto> {
  const response = await apiClient.get<DocumentDto>(`${API_BASE}/${id}`);
  const doc = mapDocument(response.data);
  await cacheDocument({
    id: doc.id,
    file_name: doc.file_name,
    status: doc.status,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    stored_filename: doc.stored_filename,
    storage_path: doc.storage_path,
    mime_type: doc.mime_type,
    file_size: doc.file_size,
    file_hash: doc.file_hash,
  });
  return doc;
}

/** Create a document via backend, then update the local cache. */
export async function createDocumentBackend(data: DocumentCreateInput): Promise<DocumentDto> {
  const response = await apiClient.post<DocumentDto>(API_BASE, {
    file_name: data.file_name,
    status: data.status,
  });
  const doc = mapDocument(response.data);
  await cacheDocument({
    id: doc.id,
    file_name: doc.file_name,
    status: doc.status,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    stored_filename: doc.stored_filename,
    storage_path: doc.storage_path,
    mime_type: doc.mime_type,
    file_size: doc.file_size,
    file_hash: doc.file_hash,
  });
  return doc;
}

/** Update a document via backend, then update the local cache. */
export async function updateDocumentBackend(
  id: number,
  data: {
    file_name?: string;
    status?: string;
  }
): Promise<DocumentDto> {
  const response = await apiClient.patch<DocumentDto>(`${API_BASE}/${id}`, {
    file_name: data.file_name,
    status: data.status,
  });
  const doc = mapDocument(response.data);
  await cacheDocument({
    id: doc.id,
    file_name: doc.file_name,
    status: doc.status,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    stored_filename: doc.stored_filename,
    storage_path: doc.storage_path,
    mime_type: doc.mime_type,
    file_size: doc.file_size,
    file_hash: doc.file_hash,
  });
  return doc;
}

/** Delete a document via backend, then remove from local cache. */
export async function deleteDocumentBackend(id: number): Promise<void> {
  await apiClient.delete(`${API_BASE}/${id}`);
  await db.documents.delete(String(id));
}

/** Upload a document file via backend, then update the local cache. */
export async function uploadDocumentBackend(
  file: File
): Promise<DocumentDto> {
  const formData = new FormData();
  formData.append('file', file);

  const response = await apiClient.post<DocumentDto>(`${API_BASE}/upload`, formData, {
    headers: {
      'Content-Type': undefined,
    },
  });
  const doc = mapDocument(response.data);
  await cacheDocument({
    id: doc.id,
    file_name: doc.file_name,
    status: doc.status,
    created_at: doc.created_at,
    updated_at: doc.updated_at,
    stored_filename: doc.stored_filename,
    storage_path: doc.storage_path,
    mime_type: doc.mime_type,
    file_size: doc.file_size,
    file_hash: doc.file_hash,
  });
  return doc;
}

/** Read documents from IndexedDB cache (read-only, no backend call). */
export async function listDocumentsFromCache(): Promise<DocumentListItem[]> {
  const rows = await db.documents.toArray();
  return rows.map((r) => ({
    id: Number(r.id),
    file_name: r.fileName,
    status: r.status,
    created_at: r.createdAt ?? undefined,
    updated_at: r.createdAt ?? undefined,
  }));
}

/** Read a single document from IndexedDB cache. */
export async function getDocumentFromCache(id: number): Promise<DocumentDto | undefined> {
  const row = await db.documents.get(String(id));
  if (!row) return undefined;
  return {
    id: Number(row.id),
    file_name: row.fileName,
    status: row.status,
    created_at: row.createdAt ?? undefined,
    updated_at: row.createdAt ?? undefined,
  };
}

/** Legacy Dexie-based document repository for OCR flow. */
export const documentRepo = {
  async add(document: Omit<Document, 'id'>): Promise<string> {
    const id = genId();
    await db.documents.add({ ...document, id });
    return id;
  },
  async getAll(): Promise<Document[]> {
    return db.documents.toArray();
  },
  async getById(id: string): Promise<Document | undefined> {
    return db.documents.get(id);
  },
  async delete(id: string): Promise<void> {
    await db.documents.delete(id);
  },
};
