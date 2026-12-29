import React, { useCallback, useEffect, useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { Button } from '../ui/Button';
import { SupplierSearchSelect } from '../ui/ProductSearchSelect';
import { TraceLink } from '../TraceLink';
import { readableError, usePagedList } from '../../hooks/usePagedList';
import { listLotsFromBackend, updateLotBackend } from '../../repositories/lotRepository';
import { getStockFromBackend } from '../../repositories/movementRepository';
import type { LotListItem } from '../../models';
import { FIELD_CLASS, FormWindow, HINT_CLASS, LABEL_CLASS, SEARCH_TOUCH_CLASS, isDuplicate } from './shared';

const formatQuantity = (n: number) => n.toLocaleString('it-IT', { maximumFractionDigits: 3 });

/** Giorno del dispositivo nella forma del campo data, AAAA-MM-GG: lo stesso mostrato nell'elenco. */
const asDay = (date: Date) =>
  `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;

const expiryText = (lot: LotListItem) =>
  lot.expiry_date ? new Date(lot.expiry_date).toLocaleDateString('it-IT') : lot.no_expiry ? 'Senza scadenza' : 'Non indicata';

/**
 * Tutti i lotti di un prodotto, dal più recente, anche quelli finiti; con canEdit si correggono.
 * `unsaved`: la finestra ha dati non salvati, si chiede prima di seguire un collegamento.
 */
export function ProductLots({ productId, unit, canEdit, unsaved }: { productId: number; unit: string; canEdit: boolean; unsaved?: boolean }) {
  const fetchPage = useCallback(
    (skip: number, limit: number) => listLotsFromBackend({ product_id: productId, order: 'newest', skip, limit }),
    [productId],
  );
  const { rows, hasMore, loading, error, moreError, reload, loadMore } = usePagedList(fetchPage, 'Impossibile caricare i lotti');
  const [editing, setEditing] = useState<LotListItem | null>(null);
  /** Giacenza per lotto, riletta insieme all'elenco; un lotto senza riga ha giacenza 0. */
  const [stock, setStock] = useState<Map<number | null, number> | 'loading' | 'failed'>('loading');

  useEffect(() => {
    if (!rows) return;
    let current = true;
    getStockFromBackend({ product_id: productId }).then(
      (found) => current && setStock(new Map(found.map((row) => [row.lot_id, row.quantity]))),
      () => current && setStock('failed'),
    );
    return () => {
      current = false;
    };
  }, [productId, rows]);

  const stockText = (lot: LotListItem) => {
    if (stock === 'loading') return '…';
    return stock === 'failed' ? 'non disponibile' : `${formatQuantity(stock.get(lot.id) ?? 0)} ${unit}`;
  };

  return (
    <section aria-label="Lotti del prodotto" className="space-y-2">
      <h3 className="font-semibold text-gray-900 dark:text-white">Lotti</h3>
      {error ? (
        <div className="space-y-2">
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>
          <Button type="button" variant="secondary" className="min-h-[44px]" onClick={reload} disabled={loading}>
            {loading ? 'Caricamento…' : 'Riprova'}
          </Button>
        </div>
      ) : !rows ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">Caricamento lotti…</p>
      ) : rows.length === 0 ? (
        <p className="text-sm text-gray-600 dark:text-gray-400">Nessun lotto.</p>
      ) : (
        <>
          <ul className="space-y-2">
            {rows.map((lot) => (
              <li
                key={lot.id}
                data-testid="catalog-lot"
                className="rounded-lg border border-gray-200 dark:border-brand-700 bg-gray-50 dark:bg-brand-700/50 p-3 text-sm"
              >
                <div className="flex items-start justify-between gap-3">
                  <span className="min-w-0 break-all font-medium text-gray-900 dark:text-white">{lot.lot_number}</span>
                  {canEdit && (
                    <Button
                      type="button"
                      variant="secondary"
                      className="shrink-0 min-h-[44px] text-sm"
                      aria-label={`Modifica lotto ${lot.lot_number}`}
                      onClick={() => setEditing(lot)}
                    >
                      Modifica
                    </Button>
                  )}
                </div>
                <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-gray-600 dark:text-gray-300">
                  <dt>Quantità iniziale</dt>
                  <dd className="break-words">{formatQuantity(lot.quantity)} {unit}</dd>
                  <dt>Giacenza</dt>
                  <dd className="break-words">{stockText(lot)}</dd>
                  <dt>Scadenza</dt>
                  <dd>{expiryText(lot)}</dd>
                  <dt>Fornitore</dt>
                  <dd className="break-words">{lot.supplier_name ?? 'Non indicato'}</dd>
                </dl>
                <TraceLink
                  lot={lot.id}
                  number={lot.lot_number}
                  onClick={(e) => {
                    if (unsaved && !window.confirm('Hai scritto dati del prodotto non ancora salvati. Se continui vanno persi.')) e.preventDefault();
                  }}
                />
              </li>
            ))}
          </ul>
          {moreError && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{moreError}</p>}
          {hasMore && (
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={loadMore} disabled={loading}>
              {loading ? 'Caricamento…' : 'Carica altri lotti'}
            </Button>
          )}
        </>
      )}
      {editing &&
        createPortal(
          <LotWindow
            lot={editing}
            unit={unit}
            onClose={() => setEditing(null)}
            onSaved={() => {
              setEditing(null);
              reload();
            }}
          />,
          document.body,
        )}
    </section>
  );
}

/** Correzione di un lotto: numero, fornitore e scadenza. La giacenza si corregge nella pagina Movimenti. */
function LotWindow({
  lot,
  unit,
  onClose,
  onSaved,
}: {
  lot: LotListItem;
  unit: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const id = useId();
  const savedDay = lot.expiry_date ? asDay(new Date(lot.expiry_date)) : '';
  const [number, setNumber] = useState(lot.lot_number);
  const [supplier, setSupplier] = useState<{ id: number; name?: string } | null>(
    lot.supplier_id === undefined ? null : { id: lot.supplier_id, name: lot.supplier_name },
  );
  /** Testo cercato e non scelto dall'elenco. */
  const [supplierQuery, setSupplierQuery] = useState('');
  const [day, setDay] = useState(savedDay);
  const [noExpiry, setNoExpiry] = useState(lot.no_expiry === true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const numberChanged = number !== lot.lot_number;
  const supplierChanged = supplier?.id !== lot.supplier_id;
  const expiryChanged = day !== savedDay || noExpiry !== (lot.no_expiry === true);
  const dirty = numberChanged || supplierChanged || expiryChanged || supplierQuery.trim() !== '';

  const problem = () => {
    if (!number.trim()) return 'Scrivi il numero di lotto.';
    if (supplierQuery.trim()) return `«${supplierQuery.trim()}» non è un fornitore dell'elenco: sceglilo tra i risultati o svuota il campo.`;
    // Un lotto già "Non indicata" può restarlo; una scadenza indicata non si perde per sbaglio.
    if (expiryChanged && !day && !noExpiry) return 'Indica la scadenza o scegli «Senza scadenza».';
    return null;
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wrong = problem();
    setError(wrong);
    if (wrong) return;
    if (!dirty) return onClose();
    setBusy(true);
    try {
      await updateLotBackend(lot.id, {
        ...(numberChanged && { lot_number: number.trim() }),
        ...(supplierChanged && { supplier_id: supplier?.id ?? null }),
        ...(expiryChanged && (noExpiry ? { no_expiry: true } : { expiry_date: `${day}T00:00:00Z` })),
      });
      onSaved();
    } catch (err) {
      setError(
        isDuplicate(err) && numberChanged
          ? `Questo prodotto ha già un lotto con il numero «${number.trim()}»: controlla il numero. Se quell'altro lotto è uno sbaglio, cambia prima il suo numero, per esempio in «${number.trim()} errato».`
          : readableError(err, 'Impossibile salvare il lotto'),
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormWindow title="Modifica lotto" dirty={dirty} busy={busy} onClose={onClose}>
      {(requestClose) => (
        <form onSubmit={handleSubmit} className="space-y-4" data-testid="lot-form">
          <div>
            <label htmlFor={`${id}-number`} className={LABEL_CLASS}>Numero di lotto</label>
            <input
              id={`${id}-number`}
              value={number}
              onChange={(e) => setNumber(e.target.value)}
              maxLength={100}
              required
              disabled={busy}
              className={FIELD_CLASS}
            />
          </div>
          <div className={SEARCH_TOUCH_CLASS}>
            <span className={LABEL_CLASS}>Fornitore</span>
            <SupplierSearchSelect
              label="Fornitore del lotto"
              placeholder="Nessun fornitore (cerca)"
              testId="lot-supplier"
              value={supplier?.id ?? null}
              selectedName={supplier?.name}
              disabled={busy}
              onQueryChange={setSupplierQuery}
              onChange={setSupplier}
            />
          </div>
          <div>
            <label htmlFor={`${id}-expiry`} className={LABEL_CLASS}>Scadenza</label>
            <input
              id={`${id}-expiry`}
              type="date"
              max="9999-12-31"
              value={day}
              onChange={(e) => setDay(e.target.value)}
              disabled={busy || noExpiry}
              className={FIELD_CLASS}
            />
            <label className="mt-1 flex items-center gap-2 min-h-[44px] text-sm text-gray-700 dark:text-gray-300">
              <input
                type="checkbox"
                className="h-5 w-5 shrink-0"
                checked={noExpiry}
                disabled={busy}
                onChange={(e) => {
                  setNoExpiry(e.target.checked);
                  if (e.target.checked) setDay('');
                }}
              />
              Senza scadenza
            </label>
            {day && day < asDay(new Date()) && (
              <p role="status" className="text-sm text-amber-700 dark:text-amber-300">
                Questa data è già passata: controllala. Puoi salvare lo stesso.
              </p>
            )}
          </div>
          <p className={HINT_CLASS}>
            Quantità iniziale: {formatQuantity(lot.quantity)} {unit}. Non si cambia da qui: la giacenza si corregge nella pagina
            Movimenti.
          </p>
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={requestClose} disabled={busy}>Annulla</Button>
            <Button type="submit" variant="primary" className="min-h-[44px]" disabled={busy}>{busy ? 'Salvataggio…' : 'Salva lotto'}</Button>
          </div>
        </form>
      )}
    </FormWindow>
  );
}
