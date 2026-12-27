import React, { useEffect, useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import type { AllergenTag } from '../domain/inventoryTypes';
import { ALLERGEN_NAMES, allergenNames } from '../domain/allergens';
import {
  ALLERGEN_CODES,
  ProductLabelData,
  confirmProductAllergensBackend,
  describeApiError,
  getProductLabelBackend,
  isAllergensChanged,
  updateProductLabelBackend,
} from '../repositories/recipeBackendRepository';

const sameTags = (a: AllergenTag[], b: AllergenTag[]) => a.length === b.length && a.every((t) => b.includes(t));

/** Una modifica fatta a schermo, in parole; `missingIn` dice se in quei dati manca ancora. */
interface Change {
  id: string;
  text: string;
  missingIn: (p: ProductLabelData) => boolean;
}

/** Modifiche fatte a schermo (`mine`) rispetto ai dati caricati (`seen`). */
function changesOf(
  seen: ProductLabelData,
  mine: Pick<ProductLabelData, 'labelName' | 'allergens' | 'mayContain'>,
): Change[] {
  const lists = [['allergens', 'Contiene'], ['mayContain', 'Può contenere']] as const;
  const changes = lists.flatMap(([key, title]) =>
    ALLERGEN_CODES.filter((c) => mine[key].includes(c) !== seen[key].includes(c)).map((c): Change => {
      const wanted = mine[key].includes(c);
      return {
        id: `${key}:${c}`,
        text: `${title} ${ALLERGEN_NAMES[c]}: ${wanted ? 'da aggiungere' : 'da togliere'}`,
        missingIn: (p) => p[key].includes(c) !== wanted,
      };
    }));
  if (mine.labelName !== seen.labelName) {
    changes.push({
      id: 'labelName',
      text: `Nome in etichetta: ${mine.labelName ? `«${mine.labelName}»` : 'vuoto'}`,
      missingIn: (p) => p.labelName !== mine.labelName,
    });
  }
  return changes;
}

/**
 * Nome in etichetta e allergeni di un prodotto del magazzino (canEdit), in due passi (D49):
 *
 * 1. "Salva" (PATCH /products/{id}): cambiare allergeni o tracce riporta il prodotto a "da verificare";
 * 2. "Confermo gli allergeni" (POST /products/{id}/allergens/confirm): registra chi e quando. Senza
 *    allergeni serve la scelta esplicita "Non contiene nessuno dei 14 allergeni".
 *
 * Finché non è confermato il server rifiuta le preparazioni che usano il prodotto. Le etichette già
 * create restano uguali. `onSaved` chiude la finestra quando qualcosa è cambiato, `onClose` altrimenti
 * (`loaded` = i dati del server si sono visti).
 *
 * Si inviano solo i campi cambiati, con gli elenchi visti all'apertura: se un altro dispositivo li ha
 * cambiati il server rifiuta e la finestra mostra quelli nuovi e le modifiche da rifare (D58). Finché ne
 * resta una non si conferma: o si rifà, o si tocca "Non servono più". Durante una richiesta la finestra
 * non si chiude e i campi sono fermi: l'esito, anche un rifiuto, deve restare visibile.
 */
export function ProductLabelModal({
  productId,
  onClose,
  onSaved,
}: {
  productId: number | null;
  onClose: (loaded: boolean) => void;
  onSaved: () => void;
}) {
  /** Dati sul server, dall'ultimo caricamento o salvataggio. */
  const [saved, setSaved] = useState<ProductLabelData | null>(null);
  const [labelName, setLabelName] = useState('');
  const [allergens, setAllergens] = useState<AllergenTag[]>([]);
  const [mayContain, setMayContain] = useState<AllergenTag[]>([]);
  const [noAllergens, setNoAllergens] = useState(false);
  // Il form compare solo dopo il caricamento del prodotto: un valore digitato prima verrebbe
  // sovrascritto dai dati in arrivo.
  const [loading, setLoading] = useState(productId !== null);
  // Caricamento fallito: nessun modulo, solo "Riprova". Con il modulo vuoto "Salva" azzerava
  // allergeni e tracce del prodotto.
  const [loadError, setLoadError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Allergeni cambiati da un altro dispositivo a finestra aperta; `lost`: modifiche rifiutate, da rifare. */
  const [notice, setNotice] = useState<{ text: string; lost: Change[] } | null>(null);
  /** Qualcosa è già stato salvato: alla chiusura la pagina si ricarica. */
  const [changed, setChanged] = useState(false);

  const show = (p: ProductLabelData) => {
    setSaved(p);
    setLabelName(p.labelName);
    setAllergens(p.allergens);
    setMayContain(p.mayContain);
    setNoAllergens(false);
  };

  useEffect(() => {
    if (productId === null) return;
    // Le risposte di un effetto già chiuso (StrictMode, cambio di prodotto) si ignorano:
    // altrimenti sovrascriverebbero ciò che l'utente sta digitando.
    let active = true;
    setLoading(true);
    setLoadError(null);
    setError(null);
    setNotice(null);
    getProductLabelBackend(productId)
      .then((p) => active && show(p))
      .catch((err) => active && setLoadError(describeApiError(err, 'Impossibile caricare il prodotto')))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [productId, attempt]);

  const toggle = (list: AllergenTag[], set: (v: AllergenTag[]) => void, code: AllergenTag) => {
    setNoAllergens(false);
    set(list.includes(code) ? list.filter((c) => c !== code) : [...list, code]);
  };

  const close = () => {
    if (busy) return;
    if (changed) onSaved();
    else onClose(saved !== null);
  };

  const allergensChanged = !!saved && !(sameTags(allergens, saved.allergens) && sameTags(mayContain, saved.mayContain));
  const labelChanged = !!saved && labelName.trim() !== saved.labelName;
  const dirty = allergensChanged || labelChanged;
  const toRedo = notice?.lost ?? [];

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (productId === null || !saved || !dirty || busy) return;
    const mine = changesOf(saved, { labelName: labelName.trim(), allergens, mayContain });
    // Rifiutate prima e non toccate da questo salvataggio.
    const others = toRedo.filter((l) => !mine.some((m) => m.id === l.id));
    setBusy(true);
    setError(null);
    try {
      const updated = await updateProductLabelBackend(productId, {
        ...(labelChanged && { labelName }),
        ...(allergensChanged && {
          allergens, mayContain, seenAllergens: saved.allergens, seenMayContain: saved.mayContain,
        }),
      });
      setChanged(true);
      show(updated);
      const lost = others.filter((l) => l.missingIn(updated));
      const text = [
        !allergensChanged && !(sameTags(updated.allergens, saved.allergens) && sameTags(updated.mayContain, saved.mayContain))
          && 'Nome salvato. Nel frattempo qualcun altro ha cambiato gli allergeni di questo prodotto: ricontrolla l\'elenco prima di confermare.',
        lost.length > 0 && 'Queste altre tue modifiche non sono ancora state salvate.',
      ].filter(Boolean).join(' ');
      setNotice(text ? { text, lost } : null);
      // Ancora da confermare, o con modifiche da rifare: la finestra resta aperta.
      if (updated.verifiedAt && lost.length === 0) onSaved();
    } catch (err) {
      const fresh = isAllergensChanged(err) ? await getProductLabelBackend(productId).catch(() => null) : null;
      if (fresh) {
        const lost = [...others, ...mine].filter((l) => l.missingIn(fresh));
        setNotice({
          text: `Qualcun altro ha cambiato gli allergeni di questo prodotto mentre la finestra era aperta. Ora vedi l'elenco aggiornato. ${lost.length > 0
            ? 'Le tue modifiche non sono state salvate.'
            : 'Le tue modifiche ci sono già.'}`,
          lost,
        });
        show(fresh);
      } else {
        // Anche il conflitto senza rilettura: le scelte restano a schermo e "Salva" riprova.
        setError(describeApiError(err, 'Impossibile salvare il prodotto'));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleConfirm = async () => {
    if (productId === null || !saved || dirty || busy || toRedo.length > 0) return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await confirmProductAllergensBackend(productId, {
        allergens: saved.allergens, mayContain: saved.mayContain, noAllergens,
      });
      onSaved();
    } catch (err) {
      setError(describeApiError(err, 'Impossibile confermare gli allergeni'));
      // Elenco cambiato da un altro dispositivo: si mostra quello nuovo, da ricontrollare.
      if (isAllergensChanged(err)) {
        try {
          show(await getProductLabelBackend(productId));
        } catch {
          // resta il messaggio di conflitto
        }
      }
    } finally {
      setBusy(false);
    }
  };

  const name = saved?.name ?? '';
  return (
    <Modal isOpen={productId !== null} onClose={close} title={name ? `Etichetta: ${name}` : 'Etichetta del prodotto'} size="lg">
      {loading ? (
        <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
      ) : loadError || !saved ? (
        <div className="space-y-4">
          <p role="alert" data-testid="product-label-load-error" className="text-sm text-red-600 dark:text-red-400">
            {loadError} Gli allergeni non sono stati modificati.
          </p>
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" onClick={close}>Chiudi</Button>
            <Button type="button" variant="primary" onClick={() => setAttempt((n) => n + 1)}>Riprova</Button>
          </div>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-4">
          <p
            data-testid="allergens-state"
            className={`rounded-xl border p-3 text-sm ${saved.verifiedAt
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-300'
              : 'border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-300'}`}
          >
            {saved.verifiedAt
              ? `Allergeni confermati il ${new Date(saved.verifiedAt).toLocaleDateString('it-IT')}${saved.verifiedByName ? ` da ${saved.verifiedByName}` : ''}.`
              : 'Allergeni da verificare: finché non li confermi non si possono creare etichette con questo prodotto.'}
          </p>
          <div>
            <label htmlFor="product-label-name" className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">
              Nome in etichetta
            </label>
            <input
              id="product-label-name"
              value={labelName}
              onChange={(e) => setLabelName(e.target.value)}
              disabled={busy}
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
                      disabled={busy}
                    />
                  </td>
                  <td className="py-1 text-center">
                    <input
                      type="checkbox"
                      aria-label={`Può contenere ${ALLERGEN_NAMES[code]}`}
                      checked={mayContain.includes(code)}
                      onChange={() => toggle(mayContain, setMayContain, code)}
                      disabled={busy}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="text-xs text-gray-500 dark:text-gray-400">
            Le modifiche valgono per le preparazioni create da ora in poi; le etichette già create non cambiano.
          </p>
          {allergensChanged && saved.verifiedAt && (
            <p role="note" className="text-sm text-amber-700 dark:text-amber-300">
              Salvando, gli allergeni tornano da verificare e vanno confermati di nuovo.
            </p>
          )}

          {!dirty && !saved.verifiedAt && (
            <div data-testid="allergens-confirm" className="space-y-3 rounded-xl border border-gray-200 dark:border-brand-700 p-3 text-sm text-gray-900 dark:text-white">
              <p>
                <strong>Contiene:</strong> {allergenNames(saved.allergens) || 'nessun allergene'}.{' '}
                <strong>Può contenere:</strong> {allergenNames(saved.mayContain) || 'nessuna traccia'}.
              </p>
              <p className="text-gray-600 dark:text-gray-300">
                Conferma solo dopo aver controllato la confezione o la scheda tecnica del prodotto.
              </p>
              {saved.allergens.length === 0 && (
                <label className="flex items-center gap-2 min-h-[44px]">
                  <input type="checkbox" checked={noAllergens} onChange={(e) => setNoAllergens(e.target.checked)} disabled={busy} />
                  Non contiene nessuno dei 14 allergeni
                </label>
              )}
            </div>
          )}

          {notice && (
            <div role="alert" data-testid="allergens-conflict" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
              <p>{notice.text}</p>
              {toRedo.length > 0 && (
                <>
                  <ul className="mt-2 list-disc pl-5 break-words">
                    {toRedo.map((l) => <li key={l.id}>{l.text}</li>)}
                  </ul>
                  <p className="my-2">
                    Se servono ancora, rifalle e salva. Altrimenti tocca «Non servono più».
                    {!saved.verifiedAt && ' Solo dopo puoi confermare gli allergeni.'}
                  </p>
                  <Button type="button" variant="secondary" onClick={() => setNotice(null)} disabled={busy}>Non servono più</Button>
                </>
              )}
            </div>
          )}
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" onClick={close} disabled={busy}>{dirty ? 'Annulla' : 'Chiudi'}</Button>
            {dirty ? (
              <Button type="submit" variant="primary" disabled={busy}>{busy ? 'Salvataggio…' : 'Salva'}</Button>
            ) : !saved.verifiedAt && (
              <Button type="button" variant="primary" onClick={handleConfirm} disabled={busy || toRedo.length > 0 || (saved.allergens.length === 0 && !noAllergens)}>
                {busy ? 'Conferma in corso…' : 'Confermo gli allergeni'}
              </Button>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}
