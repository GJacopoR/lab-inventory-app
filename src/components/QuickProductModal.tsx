import React, { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { ProductLabelModal } from './ProductLabelModal';
import { sameName } from './ui/RemoteSearchSelect';
import { useCapabilities } from '../auth/AuthContext';
import { createProductBackend, listProductsFromBackend } from '../repositories/productRepository';
import { describeApiError } from '../repositories/recipeBackendRepository';

interface QuickProduct {
  id: number;
  name: string;
  defaultUnit: string;
}

const UNITS = ['kg', 'g', 'l', 'ml', 'pz'];

/**
 * Prodotto creato mentre si scrive una ricetta (D53): nome e unità, poi la finestra degli
 * allergeni sul prodotto nuovo. Chiuderla senza confermare è ammesso: la ricetta si salva e la
 * preparazione resta bloccata fino alla conferma (D49).
 *
 * Prima di creare si cerca nel backend lo stesso nome: se c'è già si propone quello, senza doppioni.
 */
export function QuickProductModal({
  initialName,
  onSelect,
  onClose,
}: {
  initialName: string;
  /** Prodotto creato, o già in catalogo e scelto al suo posto. */
  onSelect: (product: QuickProduct) => void;
  onClose: () => void;
}) {
  const { canEdit } = useCapabilities();
  const [name, setName] = useState(initialName);
  const [unit, setUnit] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Prodotti del catalogo con lo stesso nome, trovati prima di creare. */
  const [existing, setExisting] = useState<QuickProduct[]>([]);
  const [createdId, setCreatedId] = useState<number | null>(null);
  const nameId = useId();
  const unitId = useId();
  // Finestra chiusa durante la richiesta: la risposta non sceglie più nulla nella ricetta.
  const active = useRef(true);
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    const wanted = name.trim().replace(/\s+/g, ' ');
    setError(wanted ? null : 'Scrivi il nome del prodotto.');
    setExisting([]);
    if (!wanted) return;
    setBusy(true);
    try {
      // Tutte le pagine: con molti nomi simili quello uguale può non essere tra i primi risultati.
      const same = (await listProductsFromBackend({ search: wanted, fetchAll: true })).filter((p) => sameName(p.name, wanted));
      if (!active.current) return;
      if (same.length > 0) {
        setExisting(same);
        return;
      }
      const product = await createProductBackend({ name: wanted, defaultUnit: unit });
      if (!active.current) return;
      onSelect(product);
      if (canEdit) setCreatedId(product.id);
      else onClose();
    } catch (err) {
      setError(describeApiError(err, 'Impossibile creare il prodotto'));
    } finally {
      setBusy(false);
    }
  };

  const fieldClass =
    'w-full px-3 py-2 min-h-[44px] border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500';

  // Portal: il campo sta dentro il modulo della ricetta e un modulo non può contenerne un altro.
  // Gli eventi React risalgono comunque fin lì: l'invio di queste finestre si ferma qui.
  return createPortal(
    <div onSubmit={(e) => e.stopPropagation()}>
      {createdId !== null ? (
        <ProductLabelModal productId={createdId} onClose={onClose} onSaved={onClose} />
      ) : (
        <Modal isOpen onClose={onClose} title="Nuovo prodotto" size="sm">
          <form onSubmit={handleSubmit} className="space-y-4" data-testid="quick-product-form">
            <div>
              <label htmlFor={nameId} className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Nome del prodotto</label>
              <input
                id={nameId}
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setExisting([]);
                }}
                maxLength={200}
                required
                className={fieldClass}
              />
            </div>
            <div>
              <label htmlFor={unitId} className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Unità di misura</label>
              {/* Il nome è già scritto: si parte dall'unità, e la tastiera del telefono si chiude. */}
              <select id={unitId} value={unit} onChange={(e) => setUnit(e.target.value)} required autoFocus className={fieldClass}>
                <option value="">Scegli…</option>
                {UNITS.map((u) => <option key={u} value={u}>{u}</option>)}
              </select>
              <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Lotti e giacenze di questo prodotto saranno in questa unità.</p>
            </div>
            {canEdit && (
              <p className="text-sm text-gray-600 dark:text-gray-300">
                Dopo la creazione indica gli allergeni: finché non li confermi la ricetta si salva, ma non si prepara.
              </p>
            )}

            {existing.length > 0 && (
              <div role="alert" data-testid="quick-product-existing" className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
                <p>Questo prodotto è già in catalogo: non serve crearlo di nuovo.</p>
                {existing.map((p) => (
                  <Button
                    key={p.id}
                    type="button"
                    variant="secondary"
                    className="min-h-[44px] text-sm"
                    onClick={() => {
                      onSelect(p);
                      onClose();
                    }}
                  >
                    Usa «{p.name}» ({p.defaultUnit})
                  </Button>
                ))}
              </div>
            )}
            {error && <p role="alert" data-testid="quick-product-error" className="text-sm text-red-600 dark:text-red-400">{error}</p>}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="secondary" className="min-h-[44px]" onClick={onClose}>Annulla</Button>
              <Button type="submit" variant="primary" className="min-h-[44px]" disabled={busy}>{busy ? 'Creazione…' : 'Crea prodotto'}</Button>
            </div>
          </form>
        </Modal>
      )}
    </div>,
    document.body,
  );
}
