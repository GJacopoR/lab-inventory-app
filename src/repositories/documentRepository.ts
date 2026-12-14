/**
 * Repository for Document entity.
 * Backend-first: PostgreSQL is source of truth, IndexedDB is a read-only cache.
 * All write operations go through the REST API and update the local cache only on success.
 * The cache lives in the Dexie table `cache_documents` (upsert, never `clear()`, audit D05);
 * the legacy local table `documents` is never touched by this repository.
 */
import apiClient from '../api/client';
import { db } from './db';
import { fetchAllPages, replaceCacheSnapshot, upsertCache } from './cacheSync';
import type { DocumentDto, DocumentListItem, DocumentCreateInput } from '../models';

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

/** Cache row = backend list shape (metadata only, never the file content). */
function toCacheRow(doc: DocumentListItem): DocumentListItem {
  return {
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
  };
}

/** Upsert a single document into the cache. */
async function cacheDocument(doc: DocumentListItem): Promise<void> {
  await upsertCache(db.cache_documents, [toCacheRow(doc)]);
}

/**
 * List documents from backend and refresh the local cache.
 * - default: one page (`skip`/`limit`, backend default 50), cache upsert only;
 * - `fetchAll`: every page; without `search` the cache is aligned to the full list.
 */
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
  await upsertCache(db.cache_documents, items.map(toCacheRow));
  return items;
}

/** List ALL documents from backend (every page, the backend caps `limit` at 100). */
async function listAllDocumentsFromBackend(search?: string): Promise<DocumentListItem[]> {
  const params: Record<string, string | number> = {};
  if (search) params.search = search;
  const allItems = (await fetchAllPages<unknown>(API_BASE, params)).map(mapDocumentListItem);
  if (search) {
    await upsertCache(db.cache_documents, allItems.map(toCacheRow));
  } else {
    await replaceCacheSnapshot(db.cache_documents, allItems.map(toCacheRow));
  }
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
  await db.cache_documents.delete(id);
}

/**
 * Contenuto del file di un documento, con le API autenticate (Bearer e refresh del client),
 * per mostrarlo come blob (D41): mai una navigazione a `/api/...`.
 */
export async function fetchDocumentFileBackend(id: number): Promise<Blob> {
  const response = await apiClient.get<Blob>(`${API_BASE}/${id}/file`, { responseType: 'blob' });
  return response.data;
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

/** Read documents from the IndexedDB cache (read-only, no backend call). */
export async function listDocumentsFromCache(): Promise<DocumentListItem[]> {
  return db.cache_documents.orderBy('id').toArray();
}

/** Read a single document from the IndexedDB cache. */
export async function getDocumentFromCache(id: number): Promise<DocumentDto | undefined> {
  const row = await db.cache_documents.get(id);
  if (!row) return undefined;
  return { ...row };
}
