import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { Button } from './Button';
import { TraceLink } from '../TraceLink';
import { useCapabilities } from '../../auth/AuthContext';
import { useInventory } from '../../hooks/useInventory';
import type { InventoryDetailDto } from '../../repositories/inventoryBackendRepository';
import { apiErrorMessage } from '../../util/online';

/** Quantità con al massimo 3 decimali, nel formato locale. */
const fmtQty = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 3 });
// Date nella lingua dell'app (it-IT), non nel formato del dispositivo (D38).
const fmtDate = (iso?: string | null) => (iso ? new Date(iso).toLocaleDateString('it-IT') : '-');

/** Senza data: per scelta di chi ha caricato la merce, oppure mai indicata (lotti di prima, D66). */
const lotExpiry = (lot: { expiry_date?: string | null; no_expiry?: boolean }) =>
  lot.expiry_date ? fmtDate(lot.expiry_date) : lot.no_expiry ? 'Senza scadenza' : 'Non indicata';

/**
 * Inventario in sola lettura dal backend (PR-6, audit D06).
 * - Giacenza derivata dai movimenti in PostgreSQL (IN − OUT), aggregata per prodotto.
 * - Nessuna azione di scrittura: i lotti si creano da Documenti (create-lots) e i
 *   carichi/scarichi da Movimenti. Il dettaglio collega la pagina Movimenti del prodotto.
 * - Desktop: tabella; mobile: schede.
 */
export const InventoryTable: React.FC = () => {
  const { canEdit } = useCapabilities();
  const {
    items,
    loading,
    error,
    search,
    setSearch,
    expiryFilter,
    setExpiryFilter,
    hasMore,
    loadMore,
    refresh,
    fetchItemDetails,
  } = useInventory();

  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [detail, setDetail] = useState<InventoryDetailDto | null>(null);
  const [detailError, setDetailError] = useState<string | null>(null);

  const handleExpand = async (productId: number) => {
    if (expandedId === productId) {
      setExpandedId(null);
      setDetail(null);
      return;
    }
    setExpandedId(productId);
    setDetail(null);
    setDetailError(null);
    try {
      setDetail(await fetchItemDetails(productId));
    } catch (err) {
      setDetailError(apiErrorMessage(err, 'Impossibile caricare i lotti del prodotto.'));
    }
  };

  // Mobile: lotti in schede impilate; da md in su: tabella (D38). Una tabella a 4 colonne
  // dentro la scheda mobile usciva dallo schermo (colonna Fornitore tagliata).
  const detailBlock = (productId: number, layout: 'cards' | 'table') => (
    <div className="space-y-3 min-w-0" data-testid="inventory-detail">
      {detailError && <p className="text-sm text-red-600 dark:text-red-400">{detailError}</p>}
      {!detail && !detailError && <p className="text-sm text-gray-500">Caricamento lotti…</p>}
      {detail && (
        <>
          <h4 className="font-medium text-gray-900 dark:text-white">Lotti con giacenza</h4>
          {detail.lots.length === 0 ? (
            <p className="text-sm text-gray-500">Nessun lotto con giacenza.</p>
          ) : layout === 'cards' ? (
            <ul className="space-y-2" data-testid="inventory-lot-cards">
              {detail.lots.map((lot) => (
                <li
                  key={lot.lot_id}
                  data-testid="inventory-lot-row"
                  className="rounded-lg border border-gray-200 dark:border-brand-700 bg-gray-50 dark:bg-brand-700/50 p-3 text-sm"
                >
                  <div className="font-medium text-gray-900 dark:text-white break-all">{lot.lot_number}</div>
                  <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-gray-600 dark:text-gray-300">
                    <dt>Quantità</dt>
                    <dd>{fmtQty(lot.quantity)} {detail.unit}</dd>
                    <dt>Scadenza</dt>
                    <dd>{lotExpiry(lot)}</dd>
                    <dt>Fornitore</dt>
                    <dd className="break-words">{lot.supplier_name ?? '-'}</dd>
                  </dl>
                  <TraceLink lot={lot.lot_id} number={lot.lot_number} />
                </li>
              ))}
            </ul>
          ) : (
            <table className="min-w-full table-auto border border-gray-200 dark:border-brand-700 rounded-lg overflow-hidden">
              <thead className="bg-gray-100 dark:bg-brand-700">
                <tr>
                  <th className="p-2 text-left text-xs font-semibold">Lotto</th>
                  <th className="p-2 text-right text-xs font-semibold">Quantità</th>
                  <th className="p-2 text-left text-xs font-semibold">Scadenza</th>
                  <th className="p-2 text-left text-xs font-semibold">Fornitore</th>
                </tr>
              </thead>
              <tbody className="bg-white dark:bg-brand-800 divide-y divide-gray-200 dark:divide-brand-700">
                {detail.lots.map((lot) => (
                  <tr key={lot.lot_id} data-testid="inventory-lot-row">
                    <td className="p-2 text-gray-900 dark:text-white">
                      <div>{lot.lot_number}</div>
                      <TraceLink lot={lot.lot_id} number={lot.lot_number} />
                    </td>
                    <td className="p-2 text-right text-gray-600 dark:text-gray-300">
                      {fmtQty(lot.quantity)} {detail.unit}
                    </td>
                    <td className="p-2 text-gray-600 dark:text-gray-300">{lotExpiry(lot)}</td>
                    <td className="p-2 text-gray-600 dark:text-gray-300">{lot.supplier_name ?? '-'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          {detail.unlotted_quantity !== 0 && (
            <p className="text-sm text-gray-600 dark:text-gray-300" data-testid="inventory-unlotted">
              Senza lotto: {fmtQty(detail.unlotted_quantity)} {detail.unit}
            </p>
          )}
        </>
      )}
      <Link
        to={`/movements?product_id=${productId}`}
        className="inline-block text-sm text-primary-600 dark:text-primary-400 hover:underline"
      >
        Vedi movimenti del prodotto →
      </Link>
      {canEdit && (
        <Link to={`/catalog?product=${productId}`} className="block w-fit py-3 text-sm text-primary-600 dark:text-primary-400 hover:underline">
          Modifica prodotto e lotti →
        </Link>
      )}
    </div>
  );

  return (
    <div className="space-y-4">
      {/* Filters */}
      <div className="flex flex-col sm:flex-row sm:items-center gap-3">
        <input
          type="text"
          placeholder="Cerca prodotto o SKU…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          data-testid="inventory-search"
          className="flex-1 min-w-0 px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
        />
        <select
          value={expiryFilter}
          onChange={(e) => setExpiryFilter(e.target.value as typeof expiryFilter)}
          className="w-full sm:w-40 md:w-48 px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
        >
          <option value="all">Tutti</option>
          <option value="expiring">Scadenza entro 30 giorni</option>
          <option value="expired">Con lotti scaduti</option>
        </select>
        <Button variant="secondary" onClick={refresh} className="w-full sm:w-auto">
          Aggiorna
        </Button>
      </div>

      {error && (
        <p className="text-sm text-red-600 dark:text-red-400" data-testid="inventory-error">
          {error}
        </p>
      )}
      {loading && items.length === 0 && <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>}
      {!loading && !error && items.length === 0 && (
        <p className="text-sm text-gray-500 dark:text-gray-400" data-testid="inventory-empty">
          Nessun prodotto con giacenza.
        </p>
      )}

      {/* Mobile cards view */}
      <div className="md:hidden space-y-3">
        {items.map((it) => (
          <div
            key={it.product_id}
            className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 min-w-0"
          >
            <div className="flex items-center justify-between mb-2">
              <h3 className="font-semibold text-gray-900 dark:text-white min-w-0 break-words">{it.name}</h3>
              <Button variant="secondary" onClick={() => handleExpand(it.product_id)} className="text-xs py-1 px-2">
                {expandedId === it.product_id ? 'Chiudi' : 'Dettagli'}
              </Button>
            </div>
            <div className="text-sm text-gray-600 dark:text-gray-400 space-y-1">
              <div>Quantità: {fmtQty(it.total_quantity)} {it.unit}</div>
              <div>Scadenza più vicina: {fmtDate(it.earliest_expiry)}</div>
              <div>Lotti: {it.lot_count}</div>
            </div>
            {expandedId === it.product_id && (
              <div className="mt-4 pt-4 border-t border-gray-200 dark:border-brand-700">{detailBlock(it.product_id, 'cards')}</div>
            )}
          </div>
        ))}
      </div>

      {/* Desktop table view */}
      <div className="hidden md:block overflow-x-auto">
        <table className="min-w-full table-auto border border-gray-200 dark:border-brand-700 rounded-xl overflow-hidden">
          <thead className="bg-gray-50 dark:bg-brand-700">
            <tr>
              <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Prodotto</th>
              <th className="p-3 text-right text-sm font-semibold text-gray-900 dark:text-white">Quantità</th>
              <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Unità</th>
              <th className="p-3 text-left text-sm font-semibold text-gray-900 dark:text-white">Scadenza più vicina</th>
              <th className="p-3 text-center text-sm font-semibold text-gray-900 dark:text-white">Lotti</th>
              <th className="p-3 text-center text-sm font-semibold text-gray-900 dark:text-white w-32">Azioni</th>
            </tr>
          </thead>
          <tbody className="bg-white dark:bg-brand-800 divide-y divide-gray-200 dark:divide-brand-700">
            {items.map((it) => (
              <React.Fragment key={it.product_id}>
                <tr
                  className="hover:bg-gray-50/50 dark:hover:bg-brand-700/50"
                  data-testid="inventory-row"
                  data-product-id={it.product_id}
                >
                  <td className="p-3 text-gray-900 dark:text-white" data-testid="inventory-name">{it.name}</td>
                  <td className="p-3 text-right text-gray-600 dark:text-gray-300" data-testid="inventory-qty">
                    {fmtQty(it.total_quantity)}
                  </td>
                  <td className="p-3 text-gray-600 dark:text-gray-300">{it.unit}</td>
                  <td className="p-3 text-gray-600 dark:text-gray-300">{fmtDate(it.earliest_expiry)}</td>
                  <td className="p-3 text-center text-gray-600 dark:text-gray-300" data-testid="inventory-lots">
                    {it.lot_count}
                  </td>
                  <td className="p-3">
                    <div className="flex justify-center">
                      <Button variant="secondary" onClick={() => handleExpand(it.product_id)} className="text-xs py-1 px-2">
                        {expandedId === it.product_id ? 'Chiudi' : 'Dettagli'}
                      </Button>
                    </div>
                  </td>
                </tr>
                {expandedId === it.product_id && (
                  <tr>
                    <td colSpan={6} className="p-4 bg-gray-50/50 dark:bg-brand-900/30">
                      {detailBlock(it.product_id, 'table')}
                    </td>
                  </tr>
                )}
              </React.Fragment>
            ))}
          </tbody>
        </table>
      </div>

      {hasMore && (
        <div className="flex justify-center">
          <Button variant="secondary" onClick={loadMore} disabled={loading} className="w-auto">
            {loading ? 'Caricamento…' : 'Carica altri'}
          </Button>
        </div>
      )}
    </div>
  );
};
