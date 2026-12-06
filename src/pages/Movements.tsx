/**
 * Page: Movements (M1B-B-SYNC-6).
 *
 * UI for stock movements and derived stock.
 * - List of movements with filters (product, supplier, lot, type).
 * - Create movement form (IN / OUT).
 * - Derived stock per product/lot (read-only, from backend /stock endpoint).
 * - Integrates with movementRepository (backend-first, IndexedDB cache).
 */
import React, { useCallback, useEffect, useState } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { Modal } from '../components/ui/Modal';
import { PageHeader, AnimatedPage } from '../components/ui/PageHeader';
import { useCapabilities } from '../auth/AuthContext';
import { apiErrorMessage } from '../util/online';
import {
  createMovementBackend,
  getStockFromBackend,
  listMovementsFromBackend,
  listMovementsFromCache,
} from '../repositories/movementRepository';
import type { StockRow } from '../repositories/movementRepository';
import { listProductsFromBackend } from '../repositories/productRepository';
import { listSuppliersFromBackend } from '../repositories/supplierRepository';
import { listLotsFromBackend } from '../repositories/lotRepository';
import type {
  MovementListItem,
  MovementCreateInput,
  ProductListItem,
  SupplierListItem,
  LotListItem,
} from '../models';

const MOVEMENT_TYPES: { value: 'IN' | 'OUT'; label: string }[] = [
  { value: 'IN', label: 'Entrata (IN)' },
  { value: 'OUT', label: 'Uscita (OUT)' },
];

export const MovementsPage: React.FC = () => {
  const navigate = useNavigate();
  const { canCreate, canRead, canDelete } = useCapabilities();

  const [movements, setMovements] = useState<MovementListItem[]>([]);
  const [stock, setStock] = useState<StockRow[]>([]);
  const [products, setProducts] = useState<ProductListItem[]>([]);
  const [suppliers, setSuppliers] = useState<SupplierListItem[]>([]);
  const [lots, setLots] = useState<LotListItem[]>([]);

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
  const [createLotId, setCreateLotId] = useState<number | undefined>();
  const [createSupplierId, setCreateSupplierId] = useState<number | undefined>();
  const [createType, setCreateType] = useState<'IN' | 'OUT'>('IN');
  const [createQuantity, setCreateQuantity] = useState('');
  const [createNote, setCreateNote] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [stockError, setStockError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  /** Load reference data and movements from the backend. */
  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [movs, prods, sups, lotRows] = await Promise.all([
        listMovementsFromBackend({
          product_id: filterProduct,
          supplier_id: filterSupplier,
          lot_id: filterLot,
          search: filterType || undefined,
        }),
        listProductsFromBackend(),
        listSuppliersFromBackend(),
        listLotsFromBackend({ product_id: filterProduct }),
      ]);
      setMovements(movs);
      setProducts(prods);
      setSuppliers(sups);
      setLots(lotRows);

    } catch (err: any) {
      setError(err?.message ?? 'Impossibile caricare i movimenti');
    }

    // Giacenza derivata per il filtro corrente: via apiClient (token + refresh), errore visibile.
    try {
      setStockError(null);
      setStock(await getStockFromBackend({ product_id: filterProduct, lot_id: filterLot }));
    } catch (err: any) {
      setStock([]);
      const status = err?.response?.status;
      setStockError(
        `Impossibile caricare la giacenza${status ? ` (HTTP ${status})` : ''}: ${err?.message ?? 'errore sconosciuto'}`,
      );
    } finally {
      setLoading(false);
    }
  }, [filterProduct, filterSupplier, filterLot, filterType]);

  useEffect(() => {
    if (canRead === false) {
      setError('Non hai i permessi per visualizzare i movimenti.');
      return;
    }
    loadData();
  }, [loadData, canRead]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!createProductId || !createType || !createQuantity) return;
    const qty = Number(createQuantity);
    if (!Number.isFinite(qty) || qty <= 0) {
      setError('La quantità deve essere un numero maggiore di zero.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const input: MovementCreateInput = {
        product_id: createProductId,
        lot_id: createLotId,
        supplier_id: createSupplierId,
        type: createType,
        quantity: qty,
        note: createNote || undefined,
      };
      await createMovementBackend(input);
      setSuccess('Movimento creato con successo.');
      setCreateOpen(false);
      setCreateQuantity('');
      setCreateNote('');
      await loadData();
    } catch (err: any) {
      // detail può essere un oggetto (es. 409 insufficient_stock): mai renderizzarlo grezzo.
      setError(apiErrorMessage(err, 'Impossibile creare il movimento.'));
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = async (id: number) => {
    if (!canDelete) return;
    if (!window.confirm('Sei sicuro di eliminare questo movimento?')) return;
    const { deleteMovementBackend } = await import('../repositories/movementRepository');
    setLoading(true);
    try {
      await deleteMovementBackend(id);
      setSuccess('Movimento eliminato.');
      await loadData();
    } catch (err: any) {
      setError(apiErrorMessage(err, 'Impossibile eliminare il movimento.'));
    } finally {
      setLoading(false);
    }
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
          <select
            name="filter_product"
            value={filterProduct ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setFilterProduct(v === '' ? undefined : Number(v));
            }}
            className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          >
            <option value="">Tutti</option>
            {filterProduct !== undefined && !products.some((p) => p.id === filterProduct) && (
              <option value={filterProduct}>Prodotto #{filterProduct}</option>
            )}
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Fornitore
          </label>
          <select
            value={filterSupplier ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setFilterSupplier(v === '' ? undefined : Number(v));
            }}
            className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          >
            <option value="">Tutti</option>
            {suppliers.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </div>
        <div>
          <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Lotto
          </label>
          <select
            value={filterLot ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              setFilterLot(v === '' ? undefined : Number(v));
            }}
            className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          >
            <option value="">Tutti</option>
            {lots.map((l) => (
              <option key={l.id} value={l.id}>
                {l.lot_number}
              </option>
            ))}
          </select>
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

      {/* Movements table */}
      <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 overflow-hidden">
        <div className="px-6 py-4 border-b border-gray-200 dark:border-brand-700 flex items-center justify-between">
          <h2 className="text-lg font-bold text-gray-900 dark:text-white">Elenco movimenti</h2>
          {canCreate && (
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              + Nuovo movimento
            </Button>
          )}
        </div>
        {movements.length === 0 ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            Nessun movimento trovato.
          </div>
        ) : (
          <table className="min-w-full table-auto divide-y divide-gray-200 dark:divide-brand-700">
            <thead className="bg-gray-50 dark:bg-brand-700">
              <tr>
                <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">
                  Prodotto
                </th>
                <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">
                  Lotto
                </th>
                <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">
                  Fornitore
                </th>
                <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">
                  Tipo
                </th>
                <th className="p-3 text-right text-sm font-semibold text-gray-900 dark:text-white">
                  Quantità
                </th>
                <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">
                  Data
                </th>
                {canDelete && (
                  <th className="p-3 text-center text-sm font-semibold text-gray-900 dark:text-white">
                    Azioni
                  </th>
                )}
              </tr>
            </thead>
            <tbody className="bg-white dark:bg-brand-800 divide-y divide-gray-200 dark:divide-brand-700">
              {movements.map((m) => {
                const prod = products.find((p) => p.id === m.product_id);
                const lot = lots.find((l) => l.id === m.lot_id);
                const sup = suppliers.find((s) => s.id === m.supplier_id);
                const typeLabel =
                  m.type === 'IN' ? 'Entrata' : m.type === 'OUT' ? 'Uscita' : m.type;
                return (
                  <tr key={m.id} data-testid="movement-row" className="hover:bg-gray-50/50 dark:hover:bg-brand-700/50">
                    <td className="p-3 text-gray-900 dark:text-white">
                      {prod?.name ?? `Prodotto #${m.product_id}`}
                    </td>
                    <td className="p-3 text-gray-600 dark:text-gray-300">
                      {lot?.lot_number ?? '-'}
                    </td>
                    <td className="p-3 text-gray-600 dark:text-gray-300">
                      {sup?.name ?? '-'}
                    </td>
                    <td className="p-3">
                      <span
                        className={`inline-flex items-center px-2 py-1 rounded text-xs font-medium ${
                          m.type === 'IN'
                            ? 'bg-green-100 text-green-700 dark:bg-green-900/30 dark:text-green-400'
                            : 'bg-red-100 text-red-700 dark:bg-red-900/30 dark:text-red-400'
                        }`}
                      >
                        {typeLabel}
                      </span>
                    </td>
                    <td className="p-3 text-right text-gray-900 dark:text-white">
                      {m.quantity.toLocaleString(undefined, {
                        minimumFractionDigits: 2,
                        maximumFractionDigits: 2,
                      })}
                    </td>
                    <td className="p-3 text-gray-600 dark:text-gray-300 text-sm">
                      {m.created_at ? new Date(m.created_at).toLocaleString() : '-'}
                    </td>
                    {canDelete && (
                      <td className="p-3 text-center">
                        <Button
                          variant="ghost"
                          onClick={() => handleDelete(m.id)}
                          className="text-xs py-1 px-2 text-red-600 hover:bg-red-50"
                          aria-label="Elimina movimento"
                        >
                          Elimina
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>

      {/* Create movement modal */}
      <Modal
        isOpen={createOpen}
        onClose={() => setCreateOpen(false)}
        title="Nuovo movimento"
        size="sm"
      >
        <form onSubmit={handleCreate} className="space-y-4">
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Prodotto *
            </label>
            <select
              value={createProductId ?? ''}
              onChange={(e) => setCreateProductId(e.target.value ? Number(e.target.value) : undefined)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
              required
            >
              <option value="">Seleziona prodotto</option>
              {products.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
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
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Quantità *
            </label>
            <input
              type="number"
              min="0"
              step="0.01"
              value={createQuantity}
              onChange={(e) => setCreateQuantity(e.target.value)}
              placeholder="0"
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
              required
            />
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Lotto (opzionale)
            </label>
            <select
              value={createLotId ?? ''}
              onChange={(e) => setCreateLotId(e.target.value ? Number(e.target.value) : undefined)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
            >
              <option value="">Nessun lotto</option>
              {lots.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.lot_number}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
              Fornitore (opzionale)
            </label>
            <select
              value={createSupplierId ?? ''}
              onChange={(e) => setCreateSupplierId(e.target.value ? Number(e.target.value) : undefined)}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
            >
              <option value="">Nessun fornitore</option>
              {suppliers.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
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
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={() => setCreateOpen(false)}>
              Annulla
            </Button>
            <Button type="submit" variant="primary" disabled={loading}>
              Crea movimento
            </Button>
          </div>
        </form>
      </Modal>
    </AnimatedPage>
  );
};

export default MovementsPage;
