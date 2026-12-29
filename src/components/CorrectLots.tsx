import React, { useState } from 'react';
import { Button } from './ui/Button';
import { FormWindow, WARNING_CLASS } from './catalog/shared';
import { IngredientLots } from './IngredientLots';
import { readableError } from '../hooks/usePagedList';
import { PreparationView, UsedLot, getPreparationBackend } from '../repositories/recipeBackendRepository';
import { LotOption, correctLotsBackend, isLotsChanged, refusedLotsOf } from '../repositories/traceabilityRepository';
import { expiredToday } from '../util/lotExpiry';

/** Lotti registrati, nella forma dell'elenco da cui si sceglie. */
const recordedLots = (preparation: PreparationView): LotOption[] =>
  (preparation.ingredientLots ?? []).map((l) => ({ ...l, expired: expiredToday(l.expiryDate) }));

const sameLots = (a: UsedLot[], b: UsedLot[]) => a.length === b.length && a.every((l) => b.some((m) => m.id === l.id));

/**
 * Correzione dei lotti di una preparazione (D69, canEdit). Gli ingredienti sono quelli dell'etichetta, non
 * della ricetta di oggi. Se intanto li ha corretti un altro telefono si rileggono: la scelta fatta qui
 * resta a schermo e si salva solo toccando di nuovo.
 */
export function CorrectLots({
  preparation,
  onClose,
  onChanged,
}: {
  preparation: PreparationView;
  onClose: () => void;
  /** Preparazione riletta dal server, salvata o corretta da altri. */
  onChanged: (fresh: PreparationView) => void;
}) {
  const ingredients = preparation.label.ingredientSnapshot.map((i) => ({ productId: Number(i.itemId), name: i.itemName }));
  const [recorded, setRecorded] = useState(() => recordedLots(preparation));
  const [chosen, setChosen] = useState(recorded);
  const [changed, setChanged] = useState(false);
  const [refused, setRefused] = useState<number[]>([]);
  const [version, setVersion] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dirty = !sameLots(chosen, recorded);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    if (!dirty) return onClose();
    setBusy(true);
    setError(null);
    setRefused([]);
    try {
      onChanged(await correctLotsBackend(preparation.id, chosen, recorded));
      onClose();
    } catch (err) {
      try {
        if (!isLotsChanged(err)) throw err;
        const fresh = await getPreparationBackend(preparation.id);
        const now = recordedLots(fresh);
        onChanged(fresh);
        // Già come scelto qui: un salvataggio di prima era arrivato, solo la risposta si era persa.
        if (sameLots(now, chosen)) return onClose();
        setRecorded(now);
        setChanged(true);
      } catch (problem) {
        const lots = refusedLotsOf(problem);
        setError(readableError(problem, 'Impossibile salvare i lotti'));
        if (lots) {
          setRefused(lots);
          setVersion((n) => n + 1);
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <FormWindow title="Correggi lotti" dirty={dirty} busy={busy} onClose={onClose}>
      {(requestClose) => (
        <form onSubmit={handleSubmit} className="space-y-4" data-testid="correct-lots">
          <p className="text-sm text-gray-600 dark:text-gray-400 [overflow-wrap:anywhere]">
            {preparation.label.foodNameSnapshot}, etichetta {preparation.lotCode}. L&apos;etichetta stampata non cambia.
          </p>
          <IngredientLots
            mode="correct"
            recipeId={preparation.recipeId}
            ingredients={ingredients}
            day={preparation.label.producedAt.slice(0, 10)}
            chosen={chosen}
            onChange={(lots) => {
              setChosen(lots);
              setError(null);
            }}
            recorded={recorded}
            refused={refused}
            version={version}
            disabled={busy}
          />
          {changed && (
            <div role="alert" data-testid="lots-changed" className={`${WARNING_CLASS} [overflow-wrap:anywhere]`}>
              <p>
                Nel frattempo i lotti sono stati corretti, forse da un altro telefono: la tua correzione non è stata salvata.
                Adesso sono registrati:
              </p>
              <ul className="list-disc pl-5">
                {ingredients.map((i) => (
                  <li key={i.productId}>
                    {i.name}: {recorded.filter((l) => l.productId === i.productId).map((l) => l.number).join(', ') || 'nessun lotto'}
                  </li>
                ))}
              </ul>
              <p>Qui sopra trovi ancora la tua scelta: se è quella giusta, salva di nuovo.</p>
            </div>
          )}
          {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400 [overflow-wrap:anywhere]">{error}</p>}
          <div className="flex justify-end gap-2 pt-2">
            <Button type="button" variant="secondary" className="min-h-[44px]" onClick={requestClose} disabled={busy}>Annulla</Button>
            <Button type="submit" variant="primary" className="min-h-[44px]" disabled={busy}>{busy ? 'Salvataggio…' : 'Salva lotti'}</Button>
          </div>
        </form>
      )}
    </FormWindow>
  );
}
