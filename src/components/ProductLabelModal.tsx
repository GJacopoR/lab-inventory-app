import React, { useEffect, useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import type { AllergenTag } from '../domain/inventoryTypes';
import { ALLERGEN_NAMES } from '../domain/allergens';
import {
  ALLERGEN_CODES,
  describeApiError,
  getProductLabelBackend,
  updateProductLabelBackend,
} from '../repositories/recipeBackendRepository';

/**
 * Nome in etichetta e allergeni di un prodotto del magazzino (PATCH /products/{id}, canEdit).
 * Valgono per le preparazioni create dopo il salvataggio: le etichette già create restano uguali.
 */
export function ProductLabelModal({
  productId,
  onClose,
  onSaved,
}: {
  productId: number | null;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [name, setName] = useState('');
  const [labelName, setLabelName] = useState('');
  const [allergens, setAllergens] = useState<AllergenTag[]>([]);
  const [mayContain, setMayContain] = useState<AllergenTag[]>([]);
  // Il form compare solo dopo il caricamento del prodotto: un valore digitato prima verrebbe
  // sovrascritto dai dati in arrivo.
  const [loading, setLoading] = useState(productId !== null);
  // Caricamento fallito: nessun modulo, solo "Riprova". Con il modulo vuoto "Salva" azzerava
  // allergeni e tracce del prodotto.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (productId === null) return;
    // Le risposte di un effetto già chiuso (StrictMode, cambio di prodotto) si ignorano:
    // altrimenti sovrascriverebbero ciò che l'utente sta digitando.
    let active = true;
    setLoading(true);
    setLoadError(null);
    setError(null);
    getProductLabelBackend(productId)
      .then((p) => {
        if (!active) return;
        setName(p.name);
        setLabelName(p.labelName);
        setAllergens(p.allergens);
        setMayContain(p.mayContain);
      })
      .catch((err) => active && setLoadError(describeApiError(err, 'Impossibile caricare il prodotto')))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [productId, attempt]);

  const toggle = (list: AllergenTag[], set: (v: AllergenTag[]) => void, code: AllergenTag) =>
    set(list.includes(code) ? list.filter((c) => c !== code) : [...list, code]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (productId === null || loading || loadError) return;
    setSaving(true);
    setError(null);
    try {
      await updateProductLabelBackend(productId, { labelName, allergens, mayContain });
      onSaved();
    } catch (err) {
      setError(describeApiError(err, 'Impossibile salvare il prodotto'));
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal isOpen={productId !== null} onClose={onClose} title={name ? `Etichetta: ${name}` : 'Etichetta del prodotto'} size="lg">
      {loading ? (
        <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
      ) : loadError ? (
        <div className="space-y-4">
          <p role="alert" data-testid="product-label-load-error" className="text-sm text-red-600 dark:text-red-400">
            {loadError} Gli allergeni non sono stati modificati.
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={onClose}>Chiudi</Button>
            <Button type="button" variant="primary" onClick={() => setAttempt((n) => n + 1)}>Riprova</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="product-label-name" className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">
              Nome in etichetta
            </label>
            <input
              id="product-label-name"
              value={labelName}
              onChange={(e) => setLabelName(e.target.value)}
              placeholder={name}
              maxLength={200}
              className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
            />
            <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Vuoto: in etichetta si usa il nome del prodotto.</p>
          </div>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-gray-700 dark:text-gray-300">
                <th className="py-1">Allergene</th>
                <th className="py-1 text-center">Contiene</th>
                <th className="py-1 text-center">Può contenere</th>
              </tr>
            </thead>
            <tbody>
              {ALLERGEN_CODES.map((code) => (
                <tr key={code} className="border-t border-gray-200 dark:border-brand-700 text-gray-900 dark:text-white">
                  <td className="py-1">{ALLERGEN_NAMES[code]}</td>
                  <td className="py-1 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Contiene ${ALLERGEN_NAMES[code]}`}
                      checked={allergens.includes(code)}
                      onChange={() => toggle(allergens, setAllergens, code)}
                    />
                  </td>
                  <td className="py-1 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Può contenere ${ALLERGEN_NAMES[code]}`}
                      checked={mayContain.includes(code)}
                      onChange={() => toggle(mayContain, setMayContain, code)}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Le modifiche valgono per le preparazioni create da ora in poi; le etichette già create non cambiano.
          </p>
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={onClose}>Annulla</Button>
            <Button type="submit" variant="primary" disabled={saving}>{saving ? 'Salvataggio…' : 'Salva'}</Button>
          </div>
        </form>
      )}
    </Modal>
  );
}
