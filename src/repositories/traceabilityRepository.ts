/**
 * Lotti degli ingredienti e tracciabilità per lotto (D69), sempre dal server: nessuna cache nuova.
 * Indicare un lotto non scarica il magazzino.
 */
import apiClient from '../api/client';
import { listLotsFromBackend } from './lotRepository';
import { PreparationView, UsedLot, ingredientLotsBody, mapPreparation } from './recipeBackendRepository';
import { expiredToday } from '../util/lotExpiry';

/** Lotto che si può scegliere per un ingrediente. */
export interface LotOption extends UsedLot {
  number: string;
  expiryDate: string | null;
  noExpiry: boolean;
  /** Scaduto oggi. */
  expired: boolean;
  /** Giacenza con l'unità del prodotto; assente = non nota. */
  stock?: { quantity: number; unit: string };
  loadVoided?: boolean;
}

/** Lotti di "Altri lotti" per ricerca: si raffina scrivendo. */
const OTHER_LOTS = 20;

/** Tutti i lotti di un prodotto dal più recente, anche senza giacenza, tranne quelli mai arrivati. */
export async function searchLotsOfProduct(productId: number, search?: string): Promise<LotOption[]> {
  const rows = await listLotsFromBackend({ product_id: productId, search, usable: true, order: 'newest', limit: OTHER_LOTS });
  return rows.map((l) => ({
    id: l.id,
    productId,
    number: l.lot_number,
    expiryDate: l.expiry_date ?? null,
    noExpiry: l.no_expiry === true,
    expired: expiredToday(l.expiry_date),
  }));
}

/**
 * Lotti da proporre per ogni ingrediente, nell'ordine del server: quelli con giacenza. Un prodotto che
 * non è più nella ricetta (correzione di un'etichetta di prima) ha i suoi lotti più recenti.
 */
export async function usableLotsBackend(recipeId: number, productIds: number[]): Promise<Map<number, LotOption[]>> {
  const { data } = await apiClient.get(`/recipes/${recipeId}/usable-lots`);
  const found = new Map<number, LotOption[]>(
    data.map((p: any) => [
      p.product_id,
      p.lots.map((l: any): LotOption => ({
        id: l.lot_id,
        productId: p.product_id,
        number: l.lot_number,
        expiryDate: l.expiry_date ?? null,
        noExpiry: l.no_expiry,
        expired: l.expired,
        stock: { quantity: l.stock, unit: l.unit },
      })),
    ]),
  );
  await Promise.all(
    productIds.filter((id) => !found.has(id)).map(async (id) => found.set(id, await searchLotsOfProduct(id))),
  );
  return found;
}

/** Corregge i lotti di una preparazione (canEdit). `seen` = quelli registrati che chi corregge aveva davanti. */
export async function correctLotsBackend(preparationId: number, lots: UsedLot[], seen: UsedLot[]): Promise<PreparationView> {
  const { data } = await apiClient.put(`/preparations/${preparationId}/lots`, {
    ingredient_lots: ingredientLotsBody(lots),
    seen_lot_ids: seen.map((l) => l.id),
  });
  return mapPreparation(data);
}

/** Correzione rifiutata: intanto qualcuno ha corretto i lotti (409 `lots_changed`). */
export const isLotsChanged = (err: any) => err?.response?.data?.detail?.code === 'lots_changed';

/** Lotti rifiutati dal server in una preparazione o in una correzione, altrimenti null. */
export function refusedLotsOf(err: any): number[] | null {
  const detail = err?.response?.data?.detail;
  return ['lot_not_of_ingredient', 'lot_not_found', 'lot_load_voided'].includes(detail?.code) ? detail.lot_ids ?? [] : null;
}

/** Lotto trovato dalla ricerca o aperto. */
export interface TracedLot {
  id: number;
  number: string;
  productName: string;
  /** Più di uno se la merce con questo numero è arrivata da fornitori diversi. */
  supplierNames: string[];
  expiryDate: string | null;
  noExpiry: boolean;
  loadVoided: boolean;
  /** Numero di prima della correzione, se è quello che corrisponde alla ricerca. */
  recordedNumber: string | null;
}

export interface TracedPreparation {
  id: number;
  recipeName: string;
  lotCode: string;
  /** AAAA-MM-GG */
  producedAt: string;
  quantity: number;
  unit: string;
  voided: boolean;
  /** Numero del lotto quando è stato indicato; solo tra le preparazioni che lo indicano o lo indicavano. */
  recordedNumber: string | null;
  /** Chi ha tolto il lotto e quando; solo tra le preparazioni che lo indicavano. */
  removedByName: string | null;
  removedAt: string | null;
}

/** Uscita registrata in Movimenti, non annullata. */
export interface LotUnload {
  id: number;
  createdAt: string;
  quantity: number;
  note: string | null;
  createdByName: string | null;
}

export interface LotLoad {
  id: number;
  createdAt: string;
  quantity: number;
  supplierName: string | null;
  documentName: string | null;
  createdByName: string | null;
  voidedAt: string | null;
  voidedByName: string | null;
  voidReason: string | null;
}

export interface LotTrace {
  lot: TracedLot & { expired: boolean; stock: number; unit: string };
  loads: LotLoad[];
  /** Elenchi di al massimo 200 righe; i totali contano tutto. */
  preparations: TracedPreparation[];
  preparationsTotal: number;
  /** Primo giorno di produzione controllato per `possible`, AAAA-MM-GG. */
  possibleSince: string;
  /**
   * Preparazioni con il prodotto e senza lotto, o con almeno un lotto che quel giorno non risulta arrivato
   * (di qualunque giorno): potrebbero averlo usato.
   */
  possible: TracedPreparation[];
  possibleTotal: number;
  /** Preparazioni da cui il lotto è stato tolto con una correzione. */
  removed: TracedPreparation[];
  removedTotal: number;
  /** Uscite registrate a mano: dove è andata la merce lo dice solo la nota. */
  unloads: LotUnload[];
  unloadsTotal: number;
}

const mapLot = (d: any): TracedLot => ({
  id: d.lot_id,
  number: d.lot_number,
  productName: d.product_name,
  supplierNames: d.supplier_names,
  expiryDate: d.expiry_date ?? null,
  noExpiry: d.no_expiry,
  loadVoided: d.load_voided,
  recordedNumber: d.recorded_lot_number ?? null,
});

const mapTraced = (d: any): TracedPreparation => ({
  id: d.id,
  recipeName: d.recipe_name,
  lotCode: d.lot_code,
  producedAt: d.produced_at,
  quantity: d.produced_quantity,
  unit: d.produced_unit,
  voided: d.voided_at !== null,
  recordedNumber: d.recorded_lot_number ?? null,
  removedByName: d.removed_by_name ?? null,
  removedAt: d.removed_at ?? null,
});

/**
 * Lotti di merce ed etichette il cui numero contiene il testo, 20 e 20 al massimo. Da 2 a 100 caratteri;
 * spazi, trattini, barre e punti non contano (`plainNumber`).
 */
export async function searchLotNumberBackend(q: string) {
  const { data } = await apiClient.get('/traceability/search', { params: { q } });
  return {
    lots: (data.lots as any[]).map(mapLot),
    moreLots: data.more_lots as boolean,
    preparations: (data.preparations as any[]).map(mapTraced),
    morePreparations: data.more_preparations as boolean,
  };
}

/** Da dove è arrivato un lotto e dove è finito. */
export async function traceLotBackend(lotId: number): Promise<LotTrace> {
  const { data } = await apiClient.get(`/traceability/lots/${lotId}`);
  return {
    lot: { ...mapLot(data.lot), expired: data.lot.expired, stock: data.lot.stock, unit: data.lot.unit },
    loads: data.loads.map((l: any): LotLoad => ({
      id: l.movement_id,
      createdAt: l.created_at,
      quantity: l.quantity,
      supplierName: l.supplier_name ?? null,
      documentName: l.document_name ?? null,
      createdByName: l.created_by_name ?? null,
      voidedAt: l.voided_at ?? null,
      voidedByName: l.voided_by_name ?? null,
      voidReason: l.void_reason ?? null,
    })),
    preparations: data.preparations.map(mapTraced),
    preparationsTotal: data.preparations_total,
    possibleSince: data.possible_since,
    possible: data.possible_preparations.map(mapTraced),
    possibleTotal: data.possible_preparations_total,
    removed: data.removed_from.map(mapTraced),
    removedTotal: data.removed_from_total,
    unloads: data.unloads.map((u: any): LotUnload => ({
      id: u.movement_id,
      createdAt: u.created_at,
      quantity: u.quantity,
      note: u.note ?? null,
      createdByName: u.created_by_name ?? null,
    })),
    unloadsTotal: data.unloads_total,
  };
}
