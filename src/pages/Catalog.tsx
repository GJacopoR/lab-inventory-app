/**
 * Catalogo (D68): prodotti e fornitori dal server, da correggere e da aggiungere.
 * - Vista nell'URL (`?view=products|suppliers`); `?product=<id>` apre un prodotto (dall'Inventario).
 * - Elenchi per nome, 50 alla volta: schede sotto `md`, tabella da `md` in su.
 * - Lettura per tutti; "Nuovo" con canCreate, modifiche con canEdit. Qui non si elimina nulla.
 */
import React, { useCallback, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { AnimatedPage } from '../components/ui/PageHeader';
import { QuickProductModal } from '../components/QuickProductModal';
import { ProductWindow } from '../components/catalog/ProductWindow';
import { SupplierWindow } from '../components/catalog/SupplierWindow';
import { AllergensText, FIELD_CLASS } from '../components/catalog/shared';
import { useCapabilities } from '../auth/AuthContext';
import { useIsWide } from '../hooks/useIsWide';
import { usePagedList, useSearchText } from '../hooks/usePagedList';
import { listProductsFromBackend } from '../repositories/productRepository';
import { listSuppliersFromBackend } from '../repositories/supplierRepository';
import type { ProductListItem, SupplierListItem } from '../models';

const VIEWS = [
  { id: 'products', label: 'Prodotti' },
  { id: 'suppliers', label: 'Fornitori' },
] as const;

const TH_CLASS = 'p-3 text-left text-sm font-semibold text-gray-900 dark:text-white';
const TD_CLASS = 'p-3 text-gray-600 dark:text-gray-300 [overflow-wrap:anywhere]';
const CARD_CLASS = 'block w-full p-4 text-left text-sm text-gray-600 dark:text-gray-300';

const Catalog: React.FC = () => {
  const { canRead } = useCapabilities();
  const [params, setParams] = useSearchParams();
  const view = params.get('view') === 'suppliers' ? 'suppliers' : 'products';
  const product = Number(params.get('product'));

  // Con `replace` il tasto Indietro torna alla pagina di prima, non a ogni finestra aperta.
  const openProduct = (id: number | null) =>
    setParams({ view: 'products', ...(id !== null && { product: String(id) }) }, { replace: true });

  return (
    <AnimatedPage>
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Catalogo</h1>
        {!canRead ? (
          <p role="alert" className="text-red-600 dark:text-red-400">Non hai i permessi per vedere il catalogo.</p>
        ) : (
          <>
            <div role="group" aria-label="Cosa mostrare" className="flex gap-2">
              {VIEWS.map((v) => (
                <Button
                  key={v.id}
                  type="button"
                  variant={view === v.id ? 'primary' : 'secondary'}
                  aria-pressed={view === v.id}
                  className="min-h-[44px] flex-1 sm:flex-none"
                  onClick={() => setParams({ view: v.id }, { replace: true })}
                >
                  {v.label}
                </Button>
              ))}
            </div>
            {view === 'products' ? (
              <Products openId={Number.isInteger(product) && product > 0 ? product : null} onOpen={openProduct} />
            ) : (
              <Suppliers />
            )}
          </>
        )}
      </div>
    </AnimatedPage>
  );
};

const Products: React.FC<{ openId: number | null; onOpen: (id: number | null) => void }> = ({ openId, onOpen }) => {
  const { canCreate } = useCapabilities();
  const isWide = useIsWide();
  const [text, setText, search] = useSearchText();
  const [toVerify, setToVerify] = useState(false);
  const [creating, setCreating] = useState(false);
  /** Prodotto creato, o già in catalogo e scelto al suo posto: si apre alla chiusura della finestra. */
  const chosen = useRef<number | null>(null);

  const fetchPage = useCallback(
    (skip: number, limit: number) =>
      listProductsFromBackend({ search: search || undefined, allergensUnverified: toVerify, order: 'name', skip, limit }),
    [search, toVerify],
  );
  const list = usePagedList(fetchPage, 'Impossibile caricare i prodotti');

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          type="search"
          aria-label="Cerca prodotto"
          placeholder="Cerca prodotto per nome…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={`${FIELD_CLASS} sm:max-w-md`}
        />
        {canCreate && (
          <Button type="button" variant="primary" className="min-h-[44px] whitespace-nowrap sm:ml-auto" onClick={() => setCreating(true)}>
            Nuovo prodotto
          </Button>
        )}
      </div>
      <label className="flex w-fit items-center gap-2 min-h-[44px] text-sm text-gray-700 dark:text-gray-300">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={toVerify} onChange={(e) => setToVerify(e.target.checked)} />
        Allergeni da verificare
      </label>

      <List
        list={list}
        empty={search ? 'Nessun prodotto trovato.' : toVerify ? 'Nessun prodotto da verificare.' : 'Nessun prodotto nel catalogo.'}
      >
        {(rows: ProductListItem[]) =>
          isWide ? (
            <div className="overflow-x-auto">
              <table className="min-w-full table-auto divide-y divide-gray-200 dark:divide-brand-700">
                <thead className="bg-gray-50 dark:bg-brand-700">
                  <tr>
                    <th className={TH_CLASS}>Prodotto</th>
                    <th className={TH_CLASS}>Unità</th>
                    <th className={TH_CLASS}>Codice</th>
                    <th className={TH_CLASS}>Fornitore abituale</th>
                    <th className={TH_CLASS}>Allergeni</th>
                    <th className={TH_CLASS}><span className="sr-only">Azioni</span></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-brand-700">
                  {rows.map((p) => (
                    <tr key={p.id} data-testid="catalog-product" className="hover:bg-gray-50/50 dark:hover:bg-brand-700/50">
                      <td className="p-3 text-gray-900 dark:text-white [overflow-wrap:anywhere]">{p.name}</td>
                      <td className={TD_CLASS}>{p.defaultUnit}</td>
                      <td className={TD_CLASS}>{p.sku || '-'}</td>
                      <td className={TD_CLASS}>{p.defaultSupplierName ?? '-'}</td>
                      <td className={TD_CLASS}><AllergensText product={p} /></td>
                      <td className="p-3 text-right">
                        <Button type="button" variant="secondary" className="min-h-[44px]" aria-label={`Apri ${p.name}`} onClick={() => onOpen(p.id)}>
                          Apri
                        </Button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-brand-700">
              {rows.map((p) => (
                <li key={p.id} data-testid="catalog-product">
                  <button type="button" className={`${CARD_CLASS} active:bg-gray-50 dark:active:bg-brand-700`} onClick={() => onOpen(p.id)}>
                    <span className="flex items-start justify-between gap-3 text-base text-gray-900 dark:text-white">
                      <span className="min-w-0 break-words font-medium">{p.name}</span>
                      <span className="shrink-0">{p.defaultUnit}</span>
                    </span>
                    {p.sku && <span className="mt-1 block break-words">Codice: {p.sku}</span>}
                    {p.defaultSupplierName && <span className="mt-1 block break-words">Fornitore abituale: {p.defaultSupplierName}</span>}
                    <span className="mt-1 block break-words">Allergeni: <AllergensText product={p} /></span>
                  </button>
                </li>
              ))}
            </ul>
          )
        }
      </List>

      {creating && (
        <QuickProductModal
          initialName=""
          onSelect={(p) => {
            chosen.current = p.id;
          }}
          onClose={() => {
            setCreating(false);
            if (chosen.current === null) return;
            list.reload();
            onOpen(chosen.current);
            chosen.current = null;
          }}
        />
      )}
      {openId !== null && <ProductWindow key={openId} productId={openId} onClose={() => onOpen(null)} onChanged={list.reload} />}
    </>
  );
};

const Suppliers: React.FC = () => {
  const { canCreate, canEdit } = useCapabilities();
  const isWide = useIsWide();
  const [text, setText, search] = useSearchText();
  /** Fornitore aperto, o 'new'. */
  const [open, setOpen] = useState<SupplierListItem | 'new' | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const fetchPage = useCallback(
    (skip: number, limit: number) => listSuppliersFromBackend({ search: search || undefined, order: 'name', skip, limit }),
    [search],
  );
  const list = usePagedList(fetchPage, 'Impossibile caricare i fornitori');

  const show = (supplier: SupplierListItem | 'new') => {
    setNotice(null);
    setOpen(supplier);
  };

  return (
    <>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
        <input
          type="search"
          aria-label="Cerca fornitore"
          placeholder="Cerca fornitore per nome…"
          value={text}
          onChange={(e) => setText(e.target.value)}
          className={`${FIELD_CLASS} sm:max-w-md`}
        />
        {canCreate && (
          <Button type="button" variant="primary" className="min-h-[44px] whitespace-nowrap sm:ml-auto" onClick={() => show('new')}>
            Nuovo fornitore
          </Button>
        )}
      </div>
      {notice && (
        <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800 dark:border-green-800 dark:bg-green-900/20 dark:text-green-200 [overflow-wrap:anywhere]">
          {notice}
        </p>
      )}

      <List list={list} empty={search ? 'Nessun fornitore trovato.' : 'Nessun fornitore nel catalogo.'}>
        {(rows: SupplierListItem[]) =>
          isWide ? (
            <div className="overflow-x-auto">
              <table className="min-w-full table-auto divide-y divide-gray-200 dark:divide-brand-700">
                <thead className="bg-gray-50 dark:bg-brand-700">
                  <tr>
                    <th className={TH_CLASS}>Fornitore</th>
                    <th className={TH_CLASS}>Contatto</th>
                    {canEdit && <th className={TH_CLASS}><span className="sr-only">Azioni</span></th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-gray-200 dark:divide-brand-700">
                  {rows.map((s) => (
                    <tr key={s.id} data-testid="catalog-supplier" className="hover:bg-gray-50/50 dark:hover:bg-brand-700/50">
                      <td className="p-3 text-gray-900 dark:text-white [overflow-wrap:anywhere]">{s.name}</td>
                      <td className={TD_CLASS}>{s.contact || '-'}</td>
                      {canEdit && (
                        <td className="p-3 text-right">
                          <Button type="button" variant="secondary" className="min-h-[44px]" aria-label={`Modifica ${s.name}`} onClick={() => show(s)}>
                            Modifica
                          </Button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <ul className="divide-y divide-gray-200 dark:divide-brand-700">
              {rows.map((s) => {
                const content = (
                  <>
                    <span className="block break-words text-base font-medium text-gray-900 dark:text-white">{s.name}</span>
                    {s.contact && <span className="mt-1 block break-words">{s.contact}</span>}
                  </>
                );
                return (
                  <li key={s.id} data-testid="catalog-supplier">
                    {canEdit ? (
                      <button type="button" className={`${CARD_CLASS} active:bg-gray-50 dark:active:bg-brand-700`} onClick={() => show(s)}>{content}</button>
                    ) : (
                      <div className={CARD_CLASS}>{content}</div>
                    )}
                  </li>
                );
              })}
            </ul>
          )
        }
      </List>

      {open && (
        <SupplierWindow
          key={open === 'new' ? 'new' : open.id}
          supplier={open === 'new' ? undefined : open}
          onClose={() => setOpen(null)}
          onSaved={(saved) => {
            setNotice(open === 'new' ? `Fornitore «${saved.name}» aggiunto.` : `Fornitore «${saved.name}» salvato.`);
            setOpen(null);
            list.reload();
          }}
          onOpen={show}
        />
      )}
    </>
  );
};

/** Riquadro di un elenco a pagine: caricamento, errore con "Riprova", vuoto, righe e "Carica altri". */
function List<T extends { id: number }>({
  list,
  empty,
  children,
}: {
  list: ReturnType<typeof usePagedList<T>>;
  empty: string;
  children: (rows: T[]) => React.ReactNode;
}) {
  const { rows, hasMore, loading, error, moreError, reload, loadMore } = list;
  return (
    <div aria-busy={loading} className="overflow-hidden rounded-xl border border-gray-200 bg-white shadow-sm dark:border-brand-700 dark:bg-brand-800">
      {error ? (
        <div className="p-6 text-center">
          <p role="alert" className="mb-3 text-sm text-red-600 dark:text-red-400">{error}</p>
          <Button type="button" variant="secondary" className="min-h-[44px]" onClick={reload} disabled={loading}>
            {loading ? 'Caricamento…' : 'Riprova'}
          </Button>
        </div>
      ) : !rows ? (
        <p className="p-6 text-center text-gray-600 dark:text-gray-400">Caricamento…</p>
      ) : rows.length === 0 ? (
        <p className="p-6 text-center text-gray-500 dark:text-gray-400">{loading ? 'Caricamento…' : empty}</p>
      ) : (
        <>
          {children(rows)}
          {(hasMore || moreError) && (
            <div className="border-t border-gray-200 p-4 text-center dark:border-brand-700">
              {moreError && <p role="alert" className="mb-2 text-sm text-red-600 dark:text-red-400">{moreError}</p>}
              <Button type="button" variant="secondary" className="min-h-[44px]" onClick={loadMore} disabled={loading}>
                {loading ? 'Caricamento…' : 'Carica altri'}
              </Button>
            </div>
          )}
        </>
      )}
    </div>
  );
}

export default Catalog;
