/**
 * Inventario in sola lettura dal backend (PR-6, audit D06).
 *
 * GET /inventory aggrega lato server la giacenza derivata dal ledger dei movimenti
 * (IN − OUT per prodotto e lotto, come GET /movements/stock), con ricerca, filtro di
 * scadenza e paginazione. Nessuna scrittura e nessuna cache Dexie: i carichi arrivano da
 * Documenti (create-lots) e Movimenti, che scrivono in PostgreSQL.
 */
import apiClient from '../api/client';

export type ExpiryFilter = 'all' | 'expiring' | 'expired';

/** Un prodotto con giacenza positiva. */
export interface InventoryItemDto {
  product_id: number;
  name: string;
  sku?: string | null;
  unit: string;
  total_quantity: number;
  unlotted_quantity: number;
  lot_count: number;
  earliest_expiry?: string | null;
}

export interface InventoryLotDto {
  lot_id: number;
  lot_number: string;
  quantity: number;
  expiry_date?: string | null;
  /** Senza scadenza per scelta; senza data e false = non indicata (D66). */
  no_expiry?: boolean;
  supplier_id?: number | null;
  supplier_name?: string | null;
}

export interface InventoryDetailDto {
  product_id: number;
  name: string;
  sku?: string | null;
  unit: string;
  total_quantity: number;
  unlotted_quantity: number;
  lots: InventoryLotDto[];
}

/** Dimensione di pagina della lista inventario (il backend accetta al massimo 100). */
export const INVENTORY_PAGE_SIZE = 50;

/** Una pagina dell'inventario, ordinata per nome prodotto. */
export async function listInventoryFromBackend(filter?: {
  search?: string;
  expiry?: ExpiryFilter;
  skip?: number;
  limit?: number;
}): Promise<InventoryItemDto[]> {
  const params: Record<string, string | number> = {};
  if (filter?.search) params.search = filter.search;
  if (filter?.expiry && filter.expiry !== 'all') params.expiry = filter.expiry;
  params.skip = filter?.skip ?? 0;
  params.limit = filter?.limit ?? INVENTORY_PAGE_SIZE;
  const response = await apiClient.get<InventoryItemDto[]>('/inventory', { params });
  return response.data;
}

/** Giacenza per lotto (lotti con giacenza diversa da zero) e senza lotto di un prodotto. */
export async function getInventoryDetailFromBackend(productId: number): Promise<InventoryDetailDto> {
  const response = await apiClient.get<InventoryDetailDto>(`/inventory/${productId}`);
  return response.data;
}
