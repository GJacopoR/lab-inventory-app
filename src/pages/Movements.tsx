/**
 * Page: Movements (M1B-B-SYNC-6).
 *
 * UI for stock movements and derived stock.
 * - List of movements, newest first, with filters (product, supplier, lot, type) and
 *   "Carica altri" (D52): cards below `md`, a table from `md` up.
 * - Create movement form (IN / OUT).
 * - Void with a reason (admin, D67): the row stays in the list and no longer counts in the stock.
 * - Derived stock per product/lot (read-only, from backend /stock endpoint).
 * - Integrates with movementRepository (backend-first, IndexedDB cache).
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { LotSearchSelect, ProductSearchSelect, SupplierSearchSelect } from '../components/ui/ProductSearchSelect';
import { PageHeader, AnimatedPage } from '../components/ui/PageHeader';
import { VoidDialog } from '../components/VoidDialog';
import { useCapabilities } from '../auth/AuthContext';
import { isOffline } from '../util/online';
import { voidedText } from '../util/voidedText';
import {
  createMovementBackend,
  getStockFromBackend,
  listMovementsFromBackend,
  voidMovementBackend,
} from '../repositories/movementRepository';
import type { StockRow } from '../repositories/movementRepository';
import { getProductFromBackend } from '../repositories/productRepository';
import { describeApiError } from '../repositories/recipeBackendRepository';
import type { MovementListItem, MovementCreateInput } from '../models';

const MOVEMENT_TYPES: { value: 'IN' | 'OUT'; label: string }[] = [
  { value: 'IN', label: 'Entrata (IN)' },
  { value: 'OUT', label: 'Uscita (OUT)' },
];

/** Righe per pagina: una pagina più corta è l'ultima. */
const MOVEMENTS_PAGE_SIZE = 50;

/** Quantità con segno, al massimo 3 decimali (come nel DB) e unità del prodotto. */
const fmtQty = (m: MovementListItem) =>
  `${m.type === 'OUT' ? '-' : '+'}${m.quantity.toLocaleString('it-IT', { maximumFractionDigits: 3 })}` +
  (m.product_unit ? ` ${m.product_unit}` : '');
// Data e ora nella lingua dell'app (it-IT), non nel formato del dispositivo (D38).
const fmtDateTime = (iso?: string) =>
  iso
    ? new Date(iso).toLocaleString('it-IT', {
        day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit',
      })
    : '-';
/** Un lotto è scaduto dal giorno dopo la data di scadenza. */
const isExpired = (iso?: string) => !!iso && new Date(iso).setHours(23, 59, 59, 999) < Date.now();

/** Errore di lettura in italiano, anche quando il server non risponde (mai "Network Error"). */
const readError = (err: any, fallback: string) =>
  err?.response
    ? describeApiError(err, fallback)
    : `${fallback}: il server non risponde. Controlla la connessione e riprova.`;

/** Salvataggio inviato ma senza conferma: riprovare alla cieca registrerebbe il movimento due volte. */
const MAYBE_SAVED =
  "Il movimento potrebbe essere già registrato. Chiudi questa finestra e controlla l'elenco prima di riprovare.";

/** Attesa dopo un cambio di unità (D70): un secondo Invio ravvicinato salverebbe il numero vecchio in quella nuova. */
const UNIT_CHANGED_PAUSE_MS = 1000;

const WIDE_QUERY = '(min-width: 768px)';
/** Da `md` in su la tabella, sotto le schede: una sola delle due è nel DOM. */
function useIsWide(): boolean {
  const [wide, setWide] = useState(() => window.matchMedia?.(WIDE_QUERY).matches ?? true);
  useEffect(() => {
    const query = window.matchMedia?.(WIDE_QUERY);
    if (!query) return;
    const onChange = () => setWide(query.matches);
    query.addEventListener('change', onChange);
    return () => query.removeEventListener('change', onChange);
  }, []);
  return wide;
}

const TypeBadge: React.FC<{ type: string }> = ({ type }) => (
  <span
    className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${
      type === 'IN'
        ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
        : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
    }`}
  >
    {type === 'IN' ? 'Entrata' : type === 'OUT' ? 'Uscita' : type}
  </span>
);

/** Quantità, barrata se il movimento è annullato (D67). */
const Quantity: React.FC<{ m: MovementListItem }> = ({ m }) => (m.voided_at ? <s>{fmtQty(m)}</s> : <>{fmtQty(m)}</>);

const VoidedInfo: React.FC<{ m: MovementListItem }> = ({ m }) =>
  m.voided_at ? (
    <p data-testid="movement-voided" className="mt-1 [overflow-wrap:anywhere] text-red-700 dark:text-red-300">
      <span className="mr-1 inline-flex items-center px-2 py-0.5 rounded text-xs font-medium bg-gray-200 text-gray-800 dark:bg-brand-600 dark:text-gray-100">
        Annullato
      </span>
      {voidedText(m.voided_by_name, m.voided_at, m.void_reason)}
    </p>
  ) : null;

export const MovementsPage: React.FC = () => {
  const navigate = useNavigate();
  const { canCreate, canRead, canDelete } = useCapabilities();

  const isWide = useIsWide();

  const [movements, setMovements] = useState<MovementListItem[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [moreError, setMoreError] = useState<string | null>(null);
  const [stock, setStock] = useState<StockRow[]>([]);

  // Filtro prodotto iniziale da URL (?product_id=123), utile per deep link e test.
  const [searchParams] = useSearchParams();
  const initialProduct = Number(searchParams.get('product_id'));
  const [filterProduct, setFilterProduct] = useState<number | undefined>(
    Number.isInteger(initialProduct) && initialProduct > 0 ? initialProduct : undefined,
  );
  const [filterSupplier, setFilterSupplier] = useState<number | undefined>();
  const [filterLot, setFilterLot] = useState<number | undefined>();
  const [filterType, setFilterType] = useState<string>('');

  const [createOpen, setCreateOpen] = useState(false);
  const [createProductId, setCreateProductId] = useState<number | undefined>();
  const [createProductName, setCreateProductName] = useState<string | undefined>();
  const [createProductUnit, setCreateProductUnit] = useState<string | undefined>();
  const [createLotId, setCreateLotId] = useState<number | undefined>();
  const [createLotNumber, setCreateLotNumber] = useState<string | undefined>();
  const [createLotExpiry, setCreateLotExpiry] = useState<string | undefined>();
  const [createSupplierId, setCreateSupplierId] = useState<number | undefined>();
  const [createSupplierName, setCreateSupplierName] = useState<string | undefined>();
  const [createType, setCreateType] = useState<'IN' | 'OUT'>('IN');
  const [createQuantity, setCreateQuantity] = useState('');
  const [createNote, setCreateNote] = useState('');
  const [createError, setCreateError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Blocca il secondo tocco anche prima che il pulsante risulti disabilitato.
  const savingRef = useRef(false);
  // Movimento inviato senza conferma del server: potrebbe esserci, l'elenco si rilegge alla chiusura.
  const unconfirmed = useRef<MovementCreateInput | null>(null);
  const [voiding, setVoiding] = useState<MovementListItem | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Elenco non letto: le righe di prima (altro filtro, o non aggiornate) non si mostrano.
  const [listError, setListError] = useState<string | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Scarta le risposte di un caricamento superato da uno più recente (cambio di filtro).
  const requestSeq = useRef(0);
  // La giacenza si rilegge anche da sola, a ogni annullamento: conta l'ultima richiesta partita.
  const stockSeq = useRef(0);

  const fetchPage = useCallback(
    (beforeId?: number) =>
      listMovementsFromBackend({
        product_id: filterProduct,
        supplier_id: filterSupplier,
        lot_id: filterLot,
        search: filterType || undefined,
        limit: MOVEMENTS_PAGE_SIZE,
        before_id: beforeId,
      }),
    [filterProduct, filterSupplier, filterLot, filterType],
  );

  /** Giacenza derivata per il filtro corrente: via apiClient (token + refresh), errore visibile. */
  const loadStock = useCallback(async () => {
    const seq = requestSeq.current;
    const stockRequest = ++stockSeq.current;
    const superseded = () => seq !== requestSeq.current || stockRequest !== stockSeq.current;
    try {
      setStockError(null);
      const rows = await getStockFromBackend({ product_id: filterProduct, lot_id: filterLot });
      if (!superseded()) setStock(rows);
    } catch (err: any) {
      if (superseded()) return;
      setStock([]);
      setStockError(readError(err, 'Impossibile caricare la giacenza'));
    }
  }, [filterProduct, filterLot]);

  /** Load the newest movements and the derived stock from the backend. */
  const loadData = useCallback(async () => {
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    setMoreError(null);
    try {
      const page = await fetchPage();
      if (seq !== requestSeq.current) return;
      setMovements(page);
      setHasMore(page.length === MOVEMENTS_PAGE_SIZE);
      setListError(null);
    } catch (err: any) {
      if (seq !== requestSeq.current) return;
      setHasMore(false); // "Carica altri" continuerebbe dalle righe del filtro precedente
      setListError(readError(err, 'Impossibile caricare i movimenti'));
    }

    await loadStock();
    if (seq === requestSeq.current) setLoading(false);
  }, [fetchPage, loadStock]);

  /** Pagina successiva: i movimenti più vecchi dell'ultimo in elenco. */
  const loadMore = async () => {
    const last = movements[movements.length - 1];
    if (!last || loadingMore) return;
    const seq = requestSeq.current;
    setLoadingMore(true);
    setMoreError(null);
    try {
      const page = await fetchPage(last.id);
      if (seq !== requestSeq.current) return;
      setMovements((prev) => {
        const known = new Set(prev.map((m) => m.id));
        return [...prev, ...page.filter((m) => !known.has(m.id))];
      });
      setHasMore(page.length === MOVEMENTS_PAGE_SIZE);
    } catch (err: any) {
      if (seq === requestSeq.current) setMoreError(readError(err, 'Impossibile caricare altri movimenti'));
    } finally {
      setLoadingMore(false);
    }
  };

  useEffect(() => {
    if (canRead === false) {
      setError('Non hai i permessi per visualizzare i movimenti.');
      return;
    }
    loadData();
  }, [loadData, canRead]);

  /** Apre il modulo sempre vuoto: prodotto, lotto e fornitore del movimento precedente non restano. */
  const openCreate = () => {
    setCreateProductId(undefined);
    setCreateProductName(undefined);
    setCreateProductUnit(undefined);
    setCreateLotId(undefined);
    setCreateLotNumber(undefined);
    setCreateLotExpiry(undefined);
    setCreateSupplierId(undefined);
    setCreateSupplierName(undefined);
    setCreateType('IN');
    setCreateQuantity('');
    setCreateNote('');
    setCreateError(null);
    setSuccess(null);
    setCreateOpen(true);
  };

  /** Toglie i filtri che nasconderebbero il movimento inviato: se ne toglie, l'elenco si ricarica da solo. */
  const dropHidingFilters = (sent: MovementCreateInput): boolean => {
    const hidesProduct = filterProduct !== undefined && filterProduct !== sent.product_id;
    const hidesSupplier = filterSupplier !== undefined && filterSupplier !== sent.supplier_id;
    const hidesLot = filterLot !== undefined && filterLot !== sent.lot_id;
    const hidesType = filterType !== '' && filterType !== sent.type;
    if (hidesProduct) setFilterProduct(undefined);
    if (hidesSupplier) setFilterSupplier(undefined);
    if (hidesLot) setFilterLot(undefined);
    if (hidesType) setFilterType('');
    return hidesProduct || hidesSupplier || hidesLot || hidesType;
  };

  /** Durante il salvataggio il modulo non si chiude: l'esito (anche un rifiuto) deve restare visibile. */
  const closeCreate = () => {
    if (savingRef.current) return;
    setCreateOpen(false);
    const sent = unconfirmed.current;
    if (!sent) return;
    unconfirmed.current = null;
    if (dropHidingFilters(sent)) {
      setSuccess("Ho tolto i filtri: se il movimento è stato registrato, lo trovi in cima all'elenco.");
    } else {
      loadData();
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingRef.current) return;
    if (!createProductId) {
      setCreateError('Seleziona un prodotto.');
      return;
    }
    const qty = Number(createQuantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      setCreateError('La quantità deve essere un numero maggiore di zero.');
      return;
    }
    if (isOffline()) {
      // Solo qui, prima dell'invio, "non registrato" è certo; non se un tentativo precedente è in dubbio.
      setCreateError(
        unconfirmed.current
          ? `Il telefono non è in rete. ${MAYBE_SAVED}`
          : 'Il telefono non è in rete: movimento non registrato. Riprova quando torna la connessione.',
      );
      return;
    }
    savingRef.current = true;
    setSaving(true);
    setCreateError(null);
    const input: MovementCreateInput = {
      product_id: createProductId,
      lot_id: createLotId,
      supplier_id: createSupplierId,
      type: createType,
      quantity: qty,
      unit: createProductUnit || undefined,
      note: createNote || undefined,
    };
    try {
      await createMovementBackend(input);
    } catch (err: any) {
      if (err?.response && err.response.status < 500) {
        // detail può essere un oggetto (es. 409 insufficient_stock): mai renderizzarlo grezzo.
        setCreateError(describeApiError(err, 'Impossibile creare il movimento'));
        if (err.response.data?.detail?.code === 'product_unit_changed') {
          // Unità cambiata dal Catalogo a finestra aperta (D70): si mostra quella nuova e il resto rimane
          // scritto. Se la rilettura non riesce resta la vecchia, e il server rifiuta di nuovo.
          const product = await getProductFromBackend(createProductId).catch(() => undefined);
          if (product) {
            setCreateProductUnit(product.defaultUnit);
            await new Promise((resolve) => setTimeout(resolve, UNIT_CHANGED_PAUSE_MS));
          }
        }
      } else {
        // Nessuna risposta (anche se intanto il telefono è uscito dalla rete) o 5xx: la richiesta è
        // partita e il server può averla registrata.
        unconfirmed.current = input;
        setCreateError(`Il server non ha confermato il salvataggio. ${MAYBE_SAVED}`);
      }
      return;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
    unconfirmed.current = null;
    setCreateOpen(false);
    if (dropHidingFilters(input)) {
      setSuccess('Movimento creato con successo. Ho tolto i filtri che lo nascondevano.');
    } else {
      setSuccess('Movimento creato con successo.');
      await loadData();
    }
  };

  /** Annulla il movimento scelto (D67). La riga cambia dov'è: dopo "Carica altri" non si perde il punto. */
  const handleVoid = async (reason: string) => {
    if (!voiding || !canDelete) return;
    const { id } = voiding;
    const voided = await voidMovementBackend(id, reason);
    setMovements((prev) => prev.map((m) => (m.id === id ? { ...m, ...voided } : m)));
    setVoiding(null);
    setSuccess('Movimento annullato.');
    loadStock();
  };

  const stockTotal = stock.reduce((sum, row) => sum + row.quantity, 0);

  if (loading && movements.length === 0) {
    return (
      <AnimatedPage>
        <div className="text-center py-10 text-gray-600 dark:text-gray-400">
          Caricamento movimenti…
        </div>
      </AnimatedPage>
    );
  }

  return (
    <AnimatedPage>
      {error && (
        <div className="mb-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-800 dark:text-red-200 text-sm">
          {error}
        </div>
      )}
      {success && (
        <div className="mb-4 p-3 bg-green-50 dark:bg-green-900/20 border border-green-200 dark:border-green-800 rounded-lg text-green-800 dark:text-green-200 text-sm">
          {success}
        </div>
      )}
      <PageHeader title="Movimenti di magazzino" subtitle="Gestione entrate e uscite, con giacenza derivata" />

      {/* Derived stock summary */}
      <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 p-6 mb-6">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-xl font-bold text-gray-900 dark:text-white">Giacenza derivata</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400">
              Calcolata come somma delle entrate (IN) meno le uscite (OUT).
            </p>
          </div>
          <div className="text-right">
            <div data-testid="stock-total" className="text-2xl font-bold text-brand-600 dark:text-brand-400">
              {stockTotal.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </div>
            <div data-testid="stock-rows" className="text-xs text-gray-500 dark:text-gray-400">
              {stock.length} righe
            </div>
          </div>
        </div>
        {stockError && (
          <div
            role="alert"
            data-testid="stock-error"
            className="mt-4 p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-800 dark:text-red-200 text-sm"
          >
            {stockError}
          </div>
        )}
      </div>

      {/* Filters */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Prodotto
          </label>
          {/* Ricerca lato server (D31): non solo i primi 50 prodotti. Senza scelta = tutti. */}
          <ProductSearchSelect
            label="Filtra per prodotto"
            placeholder="Tutti (cerca per filtrare)"
            testId="filter-product"
            value={filterProduct ?? null}
            clearLabel="Tutti"
            onChange={(p) => setFilterProduct(p ? p.id : undefined)}
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Fornitore
          </label>
          <SupplierSearchSelect
            label="Filtra per fornitore"
            placeholder="Tutti (cerca per filtrare)"
            testId="filter-supplier"
            value={filterSupplier ?? null}
            clearLabel="Tutti"
            onChange={(s) => setFilterSupplier(s ? s.id : undefined)}
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Lotto
          </label>
          <LotSearchSelect
            label="Filtra per lotto"
            placeholder="Tutti (cerca numero di lotto)"
            testId="filter-lot"
            productId={filterProduct}
            value={filterLot ?? null}
            clearLabel="Tutti"
            onChange={(l) => setFilterLot(l ? l.id : undefined)}
          />
        </div>
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Tipo
          </label>
          <select
            value={filterType}
            onChange={(e) => setFilterType(e.target.value)}
            className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          >
            <option value="">Tutti</option>
            {MOVEMENT_TYPES.map((t) => (
              <option key={t.value} value={t.value}>
                {t.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Movements list */}
      <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 overflow-hidden">
        <div className="px-4 md:px-6 py-4 border-b border-gray-200 dark:border-brand-700 flex items-center justify-between gap-3">
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">Elenco movimenti</h2>
          {canCreate && (
            <Button variant="primary" onClick={openCreate} className="h-11 whitespace-nowrap">
              + Nuovo movimento
            </Button>
          )}
        </div>
        {listError ? (
          <div className="p-6 text-center">
            <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{listError}</p>
            <Button variant="secondary" onClick={loadData} disabled={loading} className="h-11">
              {loading ? 'Caricamento…' : 'Riprova'}
            </Button>
          </div>
        ) : movements.length === 0 ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            Nessun movimento trovato.
          </div>
        ) : isWide ? (
          <div className="overflow-x-auto">
            <table className="min-w-full table-auto divide-y divide-gray-200 dark:divide-brand-700">
              <thead className="bg-gray-50 dark:bg-brand-700">
                <tr>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Prodotto</th>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Lotto</th>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Fornitore</th>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Tipo</th>
                  <th className="p-3 text-right text-sm font-semibold text-gray-900 dark:text-white">Quantità</th>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Data</th>
                  <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Note</th>
                  {canDelete && (
                    <th className="p-3 text-center text-sm font-semibold text-gray-900 dark:text-white">Azioni</th>
                  )}
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-brand-800 divide-y divide-gray-200 dark:divide-brand-700">
                {movements.map((m) => (
                  <tr key={m.id} data-testid="movement-row" className="hover:bg-gray-50/50 dark:hover:bg-brand-700/50">
                    <td className="p-3 text-gray-900 dark:text-white">
                      {m.product_name ?? `Prodotto #${m.product_id}`}
                    </td>
                    <td className="p-3 min-w-[7rem] [overflow-wrap:anywhere] text-gray-600 dark:text-gray-300">{m.lot_number ?? '-'}</td>
                    <td className="p-3 text-gray-600 dark:text-gray-300">{m.supplier_name ?? '-'}</td>
                    <td className="p-3">
                      <TypeBadge type={m.type} />
                    </td>
                    <td className="p-3 text-right whitespace-nowrap text-gray-900 dark:text-white"><Quantity m={m} /></td>
                    {/* I nomi utente sono spesso indirizzi lunghi: vanno a capo, o spingono "Azioni" fuori dallo schermo. */}
                    <td className="p-3 text-gray-600 dark:text-gray-300 text-sm">
                      <span className="whitespace-nowrap">{fmtDateTime(m.created_at)}</span>
                      {m.created_by_name && (
                        <div className="text-xs [overflow-wrap:anywhere]">Registrato da {m.created_by_name}</div>
                      )}
                    </td>
                    <td className="p-3 text-gray-600 dark:text-gray-300 text-sm">
                      {m.note ?? '-'}
                      <VoidedInfo m={m} />
                    </td>
                    {canDelete && (
                      <td className="p-3 text-center">
                        {!m.voided_at && (
                          <Button
                            variant="ghost"
                            onClick={() => setVoiding(m)}
                            className="text-xs py-1 px-2 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                          >
                            Annulla movimento
                          </Button>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <ul className="divide-y divide-gray-200 dark:divide-brand-700">
            {movements.map((m) => (
              <li key={m.id} data-testid="movement-row" className="p-4 text-sm text-gray-600 dark:text-gray-300">
                <div className="flex items-start justify-between gap-3 text-base text-gray-900 dark:text-white">
                  <span className="min-w-0 break-words font-medium">
                    {m.product_name ?? `Prodotto #${m.product_id}`}
                  </span>
                  <span className="shrink-0 whitespace-nowrap font-semibold"><Quantity m={m} /></span>
                </div>
                <div className="mt-1 flex items-center gap-2">
                  <TypeBadge type={m.type} />
                  <span>{fmtDateTime(m.created_at)}</span>
                </div>
                <dl className="mt-2 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
                  <dt>Lotto</dt>
                  <dd className="break-all">{m.lot_number ?? '-'}</dd>
                  <dt>Fornitore</dt>
                  <dd className="break-words">{m.supplier_name ?? '-'}</dd>
                  {m.note && (
                    <>
                      <dt>Note</dt>
                      <dd className="break-words">{m.note}</dd>
                    </>
                  )}
                </dl>
                {m.created_by_name && <p className="mt-1 break-words">Registrato da {m.created_by_name}</p>}
                <VoidedInfo m={m} />
                {canDelete && !m.voided_at && (
                  <Button
                    variant="ghost"
                    onClick={() => setVoiding(m)}
                    className="mt-1 -ml-4 h-11 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                  >
                    Annulla movimento
                  </Button>
                )}
              </li>
            ))}
          </ul>
        )}
        {movements.length > 0 && (hasMore || moreError) && (
          <div className="p-4 border-t border-gray-200 dark:border-brand-700 text-center">
            {moreError && (
              <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">{moreError}</p>
            )}
            <Button variant="secondary" onClick={loadMore} disabled={loadingMore || loading} className="h-11">
              {loadingMore ? 'Caricamento…' : 'Carica altri'}
            </Button>
          </div>
        )}
      </div>

      {/* Create movement modal */}
      <Modal
        isOpen={createOpen}
        onClose={closeCreate}
        title="Nuovo movimento"
        size="sm"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Prodotto *
            </label>
            <ProductSearchSelect
              label="Prodotto del movimento"
              placeholder="Cerca prodotto…"
              testId="create-product"
              value={createProductId ?? null}
              selectedName={createProductName}
              disabled={saving}
              onChange={(p) => {
                setCreateProductId(p ? p.id : undefined);
                setCreateProductName(p ? p.name : undefined);
                setCreateProductUnit(p ? p.defaultUnit : undefined);
                setCreateLotId(undefined);
                setCreateLotNumber(undefined);
                setCreateLotExpiry(undefined);
              }}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Tipo *
            </label>
            <select
              value={createType}
              onChange={(e) => setCreateType(e.target.value as 'IN' | 'OUT')}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
              required
            >
              {MOVEMENT_TYPES.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="movement-quantity" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Quantità *
            </label>
            <div className="flex items-center gap-2">
              <input
                id="movement-quantity"
                type="number"
                min="0"
                step="0.001"
                value={createQuantity}
                onChange={(e) => setCreateQuantity(e.target.value)}
                placeholder="0"
                className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                required
              />
              {createProductUnit && (
                <span data-testid="create-unit" className="shrink-0 text-gray-700 dark:text-gray-300">{createProductUnit}</span>
              )}
            </div>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Lotto (opzionale)
            </label>
            <LotSearchSelect
              label="Lotto del movimento"
              placeholder="Nessun lotto (cerca per scegliere)"
              testId="create-lot"
              productId={createProductId}
              value={createLotId ?? null}
              selectedName={createLotNumber}
              clearLabel="Nessun lotto"
              onChange={(l) => {
                setCreateLotId(l ? l.id : undefined);
                setCreateLotNumber(l ? l.lotNumber : undefined);
                setCreateLotExpiry(l ? l.expiryDate : undefined);
              }}
            />
            {/* Solo un avviso: lo scarico di un lotto scaduto (es. smaltimento) resta possibile. */}
            {createType === 'OUT' && isExpired(createLotExpiry) && (
              <p role="status" data-testid="create-lot-expired" className="mt-1 text-sm text-amber-700 dark:text-amber-300">
                Lotto scaduto il {new Date(createLotExpiry!).toLocaleDateString('it-IT')}.
              </p>
            )}
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Fornitore (opzionale)
            </label>
            <SupplierSearchSelect
              label="Fornitore del movimento"
              placeholder="Nessun fornitore (cerca per scegliere)"
              testId="create-supplier"
              value={createSupplierId ?? null}
              selectedName={createSupplierName}
              clearLabel="Nessun fornitore"
              onChange={(s) => {
                setCreateSupplierId(s ? s.id : undefined);
                setCreateSupplierName(s ? s.name : undefined);
              }}
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Note
            </label>
            <input
              type="text"
              value={createNote}
              onChange={(e) => setCreateNote(e.target.value)}
              placeholder="Es. Ricevuta merce"
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
            />
          </div>
          {createError && (
            <p role="alert" data-testid="create-error" className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-800 dark:text-red-200 text-sm">
              {createError}
            </p>
          )}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={closeCreate} disabled={saving} className="h-11">
              Annulla
            </Button>
            <Button type="submit" variant="primary" disabled={saving} className="h-11">
              {saving ? 'Salvataggio…' : 'Crea movimento'}
            </Button>
          </div>
        </form>
      </Modal>

      {voiding && (
        <VoidDialog
          what="movimento"
          summary={[
            ['Prodotto', voiding.product_name ?? `Prodotto #${voiding.product_id}`],
            ['Quantità', fmtQty(voiding)],
            ['Lotto', voiding.lot_number ?? '-'],
            ['Data', fmtDateTime(voiding.created_at)],
          ]}
          onConfirm={handleVoid}
          onClose={(failed) => {
            setVoiding(null);
            if (failed) loadData();
          }}
        />
      )}
    </AnimatedPage>
  );
};

export default MovementsPage;
