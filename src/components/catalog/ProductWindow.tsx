import React, { useEffect, useId, useState } from 'react';
import { Button } from '../ui/Button';
import { SupplierSearchSelect } from '../ui/ProductSearchSelect';
import { sameName } from '../ui/RemoteSearchSelect';
import { ProductLabelModal } from '../ProductLabelModal';
import { useCapabilities } from '../../auth/AuthContext';
import { allergenNames } from '../../domain/allergens';
import { readableError } from '../../hooks/usePagedList';
import { getProductFromBackend, listProductsFromBackend, updateProductBackend } from '../../repositories/productRepository';
import type { ProductDto } from '../../models';
import { ProductLots } from './ProductLots';
import {
  AllergensText,
  FIELD_CLASS,
  FormWindow,
  HINT_CLASS,
  LABEL_CLASS,
  SEARCH_TOUCH_CLASS,
  WARNING_CLASS,
  cleanName,
  findSameName,
  isDuplicate,
} from './shared';

const UNITS = ['kg', 'g', 'l', 'ml', 'pz'];

/**
 * Un prodotto del catalogo (D68): dati, allergeni e lotti. Si legge dal server all'apertura e si inviano
 * solo i campi cambiati. Senza canEdit è in sola lettura. `onChanged` a ogni modifica salvata: l'elenco
 * sotto si rilegge, la finestra resta aperta.
 */
export function ProductWindow({
  productId,
  onClose,
  onChanged,
}: {
  productId: number;
  onClose: () => void;
  onChanged: () => void;
}) {
  const { canEdit } = useCapabilities();
  const id = useId();
  const [product, setProduct] = useState<ProductDto | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [name, setName] = useState('');
  const [sku, setSku] = useState('');
  const [unit, setUnit] = useState('');
  const [supplier, setSupplier] = useState<{ id: number; name?: string } | null>(null);
  /** Testo cercato e non scelto dall'elenco. */
  const [supplierQuery, setSupplierQuery] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  /** Un altro prodotto ha già il nome scritto: si salva solo con la conferma. */
  const [nameTaken, setNameTaken] = useState(false);
  const [labelOpen, setLabelOpen] = useState(false);

  const show = (p: ProductDto) => {
    setProduct(p);
    setName(p.name);
    setSku(p.sku ?? '');
    setUnit(p.defaultUnit);
    setSupplier((current) =>
      p.defaultSupplierId === undefined ? null : current?.id === p.defaultSupplierId ? current : { id: p.defaultSupplierId },
    );
  };

  useEffect(() => {
    let active = true;
    setLoadError(null);
    getProductFromBackend(productId)
      .then((p) => active && show(p))
      .catch((err) => active && setLoadError(readableError(err, 'Impossibile caricare il prodotto')));
    return () => {
      active = false;
    };
  }, [productId, attempt]);

  if (!product) {
    // Frammento come qui sotto: all'arrivo dei dati la finestra resta la stessa, non si riapre.
    return (
      <>
        <FormWindow title="Prodotto" dirty={false} busy={false} onClose={onClose}>
          {(requestClose) =>
            loadError ? (
              <div className="space-y-4">
                <p role="alert" className="text-sm text-red-600 dark:text-red-400">{loadError}</p>
                <div className="flex justify-end gap-2">
                  <Button type="button" variant="secondary" className="min-h-[44px]" onClick={requestClose}>Chiudi</Button>
                  <Button type="button" variant="primary" className="min-h-[44px]" onClick={() => setAttempt((n) => n + 1)}>Riprova</Button>
                </div>
              </div>
            ) : (
              <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
            )
          }
        </FormWindow>
      </>
    );
  }

  const nameChanged = name !== product.name;
  const skuChanged = sku !== (product.sku ?? '');
  const unitChanged = unit !== product.defaultUnit;
  const supplierChanged = supplier?.id !== product.defaultSupplierId;
  const dirty = nameChanged || skuChanged || unitChanged || supplierChanged || supplierQuery.trim() !== '';

  /** Ogni modifica toglie gli avvisi del salvataggio precedente. */
  const edit = (change: () => void) => {
    change();
    setSaved(false);
    setNameTaken(false);
  };

  const save = async (acceptName: boolean) => {
    if (busy) return;
    const wanted = cleanName(name);
    const typed = supplierQuery.trim();
    const wrong = !wanted
      ? 'Scrivi il nome del prodotto.'
      : typed
        ? `«${typed}» non è un fornitore dell'elenco: sceglilo tra i risultati o svuota il campo.`
        : null;
    setSaved(false);
    setNameTaken(false);
    setError(wrong);
    if (wrong || !dirty) return;
    setBusy(true);
    try {
      if (!acceptName && !sameName(wanted, product.name)) {
        const search = (word: string) => listProductsFromBackend({ search: word, fetchAll: true });
        if ((await findSameName(search, wanted, product.id)).length > 0) return setNameTaken(true);
      }
      show(
        await updateProductBackend(product.id, {
          ...(nameChanged && { name: wanted }),
          ...(skuChanged && { sku: sku.trim() || null }),
          ...(unitChanged && { defaultUnit: unit }),
          ...(supplierChanged && { defaultSupplierId: supplier?.id ?? null }),
        }),
      );
      setSaved(true);
      onChanged();
    } catch (err: any) {
      if (err?.response?.data?.detail?.code === 'product_unit_locked') {
        // Nel frattempo è arrivato un lotto o un movimento: torna l'unità del server, il resto resta scritto.
        const current = await getProductFromBackend(product.id).catch(() => product);
        setProduct({ ...product, defaultUnit: current.defaultUnit, unitLocked: true });
        setUnit(current.defaultUnit);
      }
      setError(
        isDuplicate(err) && skuChanged
          ? `Il codice «${sku.trim()}» è già di un altro prodotto: scrivine uno diverso o lascia il campo vuoto.`
          : readableError(err, 'Impossibile salvare il prodotto'),
      );
    } finally {
      setBusy(false);
    }
  };

  /** Dopo la finestra Allergeni si aggiorna solo lo stato degli allergeni: il resto può essere in modifica. */
  const refreshAllergens = async () => {
    setLabelOpen(false);
    onChanged();
    try {
      const { allergens, mayContain, allergensVerifiedAt } = await getProductFromBackend(product.id);
      setProduct((p) => p && { ...p, allergens, mayContain, allergensVerifiedAt });
    } catch (err) {
      setError(readableError(err, 'Impossibile rileggere gli allergeni'));
    }
  };

  const traces = allergenNames(product.mayContain ?? []);
  // Solo un «no» esplicito la sblocca: dopo un ritorno alla versione precedente il server non manda il dato
  // e non rifiuta il cambio, e 5 kg diventerebbero 5 g.
  const unitLocked = product.unitLocked !== false;
  return (
    <>
      <FormWindow title={canEdit ? 'Modifica prodotto' : 'Prodotto'} dirty={canEdit && dirty} busy={busy} onClose={onClose}>
        {(requestClose) => (
          <div className="space-y-6" data-testid="product-window">
            <section aria-label="Allergeni" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 dark:border-brand-700 p-3 text-sm text-gray-900 dark:text-white">
              <p className="min-w-0 flex-1 basis-40 break-words" data-testid="product-allergens">
                Allergeni: <AllergensText product={product} />
                {product.allergensVerifiedAt && traces && <>. Può contenere: {traces}</>}
              </p>
              {canEdit && (
                <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => setLabelOpen(true)} disabled={busy}>
                  Allergeni
                </Button>
              )}
            </section>

            <form
              className="space-y-4"
              data-testid="product-form"
              onSubmit={(e) => {
                e.preventDefault();
                save(false);
              }}
            >
              <div>
                <label htmlFor={`${id}-name`} className={LABEL_CLASS}>Nome</label>
                <input
                  id={`${id}-name`}
                  value={name}
                  onChange={(e) => edit(() => setName(e.target.value))}
                  maxLength={200}
                  required
                  disabled={!canEdit || busy}
                  className={FIELD_CLASS}
                />
              </div>
              <div>
                <label htmlFor={`${id}-unit`} className={LABEL_CLASS}>Unità di misura</label>
                <select
                  id={`${id}-unit`}
                  value={unit}
                  onChange={(e) => edit(() => setUnit(e.target.value))}
                  disabled={!canEdit || busy || unitLocked}
                  aria-describedby={canEdit && unitLocked ? `${id}-unit-locked` : undefined}
                  className={FIELD_CLASS}
                >
                  {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
                  {!UNITS.includes(product.defaultUnit) && <option value={product.defaultUnit}>{product.defaultUnit}</option>}
                </select>
                {canEdit && unitLocked && (
                  <p id={`${id}-unit-locked`} data-testid="unit-locked" className={HINT_CLASS}>
                    Non si può cambiare: le quantità di lotti e movimenti di questo prodotto sono scritte in {product.defaultUnit}. Se
                    l&apos;unità è sbagliata, cambia prima il nome di questo prodotto (per esempio aggiungi «vecchio» alla fine), poi
                    creane uno nuovo con il nome e l&apos;unità giusti e usalo nelle ricette al posto di questo.
                  </p>
                )}
              </div>
              <div>
                <label htmlFor={`${id}-sku`} className={LABEL_CLASS}>Codice (facoltativo)</label>
                <input
                  id={`${id}-sku`}
                  value={sku}
                  onChange={(e) => edit(() => setSku(e.target.value))}
                  maxLength={100}
                  disabled={!canEdit || busy}
                  className={FIELD_CLASS}
                />
              </div>
              <div className={SEARCH_TOUCH_CLASS}>
                <span className={LABEL_CLASS}>Fornitore abituale (facoltativo)</span>
                <SupplierSearchSelect
                  label="Fornitore abituale"
                  placeholder={canEdit ? 'Nessun fornitore (cerca)' : 'Nessun fornitore'}
                  testId="product-supplier"
                  value={supplier?.id ?? null}
                  selectedName={supplier?.name}
                  disabled={!canEdit || busy}
                  onQueryChange={(q) => edit(() => setSupplierQuery(q))}
                  onChange={(s) => edit(() => setSupplier(s))}
                />
              </div>
              {nameTaken && (
                <div role="alert" data-testid="product-name-taken" className={WARNING_CLASS}>
                  <p>Un altro prodotto si chiama già così. Se salvi, nell&apos;elenco ce ne saranno due con lo stesso nome.</p>
                  <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => save(true)}>Salva lo stesso</Button>
                </div>
              )}
              {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
              {saved && !dirty && <p role="status" className="text-sm text-emerald-700 dark:text-emerald-300">Modifiche salvate.</p>}
              {canEdit && (
                <div className="flex justify-end">
                  <Button type="submit" variant="primary" className="min-h-[44px]" disabled={busy || !dirty}>
                    {busy ? 'Salvataggio…' : 'Salva prodotto'}
                  </Button>
                </div>
              )}
            </form>

            <ProductLots productId={product.id} unit={product.defaultUnit} canEdit={canEdit} />

            <div className="flex justify-end">
              <Button type="button" variant="secondary" className="min-h-[44px]" onClick={requestClose} disabled={busy}>Chiudi</Button>
            </div>
          </div>
        )}
      </FormWindow>
      {/* Fuori dalla finestra: contiene un modulo, che non può stare dentro quello del prodotto. */}
      {labelOpen && (
        <ProductLabelModal
          productId={product.id}
          onClose={(loaded) => (loaded ? refreshAllergens() : setLabelOpen(false))}
          onSaved={refreshAllergens}
        />
      )}
    </>
  );
}
