import React, { useEffect, useId, useState } from 'react';
import { Button } from './ui/Button';
import { RemoteSearchSelect } from './ui/RemoteSearchSelect';
import { SEARCH_TOUCH_CLASS } from './catalog/shared';
import { useSettling } from '../hooks/useSettling';
import { LotOption, searchLotsOfProduct, usableLotsBackend } from '../repositories/traceabilityRepository';
import { formatDecimal } from '../util/decimal';
import { expiredOn, expiryText } from '../util/lotExpiry';

/** Lotti con giacenza mostrati per ingrediente prima di "Mostra altri". */
const FIRST_LOTS = 5;

const TEXTS = {
  prepare: {
    hint: 'Tocca i lotti che stai usando. Le giacenze non cambiano.',
    unreadable: "Impossibile leggere i lotti. Puoi riprovare, oppure preparare l'etichetta adesso e indicare i lotti dopo.",
  },
  correct: {
    hint: 'Tocca i lotti usati davvero. Le giacenze non cambiano.',
    unreadable: 'Impossibile leggere i lotti. Controlla la connessione e riprova.',
  },
};

export interface LotsIngredient {
  productId: number;
  name: string;
}

interface IngredientLotsProps {
  mode: keyof typeof TEXTS;
  recipeId: number;
  ingredients: LotsIngredient[];
  /** Giorno di produzione AAAA-MM-GG, per dire quali lotti erano già scaduti. */
  day: string;
  chosen: LotOption[];
  onChange: (chosen: LotOption[]) => void;
  /** Lotti già registrati: si vedono anche senza giacenza. */
  recorded?: LotOption[];
  /** Lotti rifiutati dal server all'ultimo invio. */
  refused?: number[];
  /** Cambia per rileggere i lotti dopo un rifiuto. */
  version?: number;
  disabled?: boolean;
}

/**
 * Lotti usati in una preparazione, per ingrediente (D69). Nessuno è mai preselezionato, nemmeno se è
 * l'unico: un lotto che nessuno ha guardato sarebbe un dato falso. Si registra soltanto, non si scarica.
 */
export const IngredientLots: React.FC<IngredientLotsProps> = ({
  mode,
  recipeId,
  ingredients,
  day,
  chosen,
  onChange,
  recorded = [],
  refused = [],
  version = 0,
  disabled,
}) => {
  const titleId = useId();
  const [usable, setUsable] = useState<Map<number, LotOption[]> | null>(null);
  const [reading, setReading] = useState(true);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  /**
   * Aumenta quando sotto il dito compaiono altri lotti, anche appena letti: un secondo tocco ne
   * sceglierebbe o toglierebbe uno a caso. Lo stesso appena si apre la finestra.
   */
  const [moved, setMoved] = useState(0);
  const settling = useSettling(moved, true);
  const productIds = ingredients.map((i) => i.productId);

  useEffect(() => {
    let current = true;
    setReading(true);
    usableLotsBackend(recipeId, productIds)
      .then(
        (found) => {
          if (!current) return;
          setUsable(found);
          setFailed(false);
          setMoved((n) => n + 1);
        },
        () => current && setFailed(true),
      )
      .then(() => current && setReading(false));
    return () => {
      current = false;
    };
  }, [recipeId, productIds.join(), version, attempt]);

  const toggle = (lot: LotOption) =>
    onChange(chosen.some((l) => l.id === lot.id) ? chosen.filter((l) => l.id !== lot.id) : [...chosen, lot]);

  return (
    <section aria-labelledby={titleId} data-testid="ingredient-lots" className={`space-y-3 border-t border-gray-200 pt-3 dark:border-brand-700 ${settling ? 'pointer-events-none' : ''}`}>
      <div>
        <h3 id={titleId} className="font-semibold text-gray-900 dark:text-white">Lotti usati</h3>
        <p className="text-sm text-gray-600 dark:text-gray-400">{TEXTS[mode].hint}</p>
      </div>
      {failed && (
        <div className="space-y-2">
          <p role="alert" data-testid="lots-unreadable" className="text-sm text-amber-700 dark:text-amber-300">{TEXTS[mode].unreadable}</p>
          <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => setAttempt((n) => n + 1)} disabled={reading}>
            {reading ? 'Caricamento…' : 'Riprova'}
          </Button>
        </div>
      )}
      {ingredients.map((ingredient) => (
        <IngredientGroup
          key={ingredient.productId}
          ingredient={ingredient}
          usable={usable?.get(ingredient.productId) ?? null}
          reading={reading && !failed}
          day={day}
          chosen={chosen.filter((l) => l.productId === ingredient.productId)}
          recorded={recorded.filter((l) => l.productId === ingredient.productId)}
          refused={refused}
          disabled={disabled}
          onToggle={toggle}
          onMoved={() => setMoved((n) => n + 1)}
        />
      ))}
    </section>
  );
};

/** Un ingrediente: lotti con giacenza, poi quelli già registrati o presi da "Altri lotti". */
const IngredientGroup: React.FC<{
  ingredient: LotsIngredient;
  /** null = non letti. */
  usable: LotOption[] | null;
  reading: boolean;
  day: string;
  chosen: LotOption[];
  recorded: LotOption[];
  refused: number[];
  disabled?: boolean;
  onToggle: (lot: LotOption) => void;
  /** L'elenco si è allungato, o si è chiusa la ricerca che copriva gli altri lotti. */
  onMoved: () => void;
}> = ({ ingredient, usable, reading, day, chosen, recorded, refused, disabled, onToggle, onMoved }) => {
  const { name, productId } = ingredient;
  const [expanded, setExpanded] = useState(false);
  const [searching, setSearching] = useState(false);
  /** Scelti da qui: restano nell'elenco anche se si toglie la spunta. */
  const [picked, setPicked] = useState<LotOption[]>(chosen);

  const isChosen = (lot: LotOption) => chosen.some((l) => l.id === lot.id);
  const withStock = usable ?? [];
  const first = withStock.filter((lot, n) => expanded || n < FIRST_LOTS || isChosen(lot));
  const hidden = withStock.length - first.length;
  const others = new Map([...recorded, ...picked, ...chosen].map((l) => [l.id, l]));
  withStock.forEach((l) => others.delete(l.id));
  const rows = [...first, ...others.values()];

  const pick = (lot: LotOption) => {
    onMoved();
    setPicked((prev) => [...prev, lot]);
    if (!isChosen(lot)) onToggle(lot);
  };

  return (
    <div role="group" aria-label={`Lotti di ${name}`} data-testid="ingredient-lots-group" className="rounded-xl border border-gray-200 p-3 dark:border-brand-700">
      <h4 className="text-sm font-medium text-gray-900 dark:text-white [overflow-wrap:anywhere]">{name}</h4>
      {!usable && reading && <p className="text-sm text-gray-600 dark:text-gray-400">Caricamento lotti…</p>}
      {usable && rows.length === 0 && <p className="text-sm text-gray-600 dark:text-gray-400">Nessun lotto con giacenza.</p>}
      {rows.map((lot) => (
        <label key={lot.id} data-testid="ingredient-lot" className="flex min-h-[44px] cursor-pointer items-start gap-3 py-2 text-sm">
          <input
            type="checkbox"
            className="mt-0.5 h-5 w-5 shrink-0"
            checked={isChosen(lot)}
            disabled={disabled}
            onChange={() => onToggle(lot)}
          />
          <span className="min-w-0 text-gray-600 dark:text-gray-300">
            <span className="block font-medium text-gray-900 dark:text-white [overflow-wrap:anywhere]">{lot.number}</span>{' '}
            <span className={expiredOn(lot, day) ? 'font-medium text-amber-700 dark:text-amber-300' : undefined}>{expiryText(lot)}</span>
            {lot.stock && ` · Giacenza ${formatDecimal(lot.stock.quantity)} ${lot.stock.unit}`}
            {lot.loadVoided && <span className="block text-amber-700 dark:text-amber-300">Carico annullato</span>}
            {refused.includes(lot.id) && isChosen(lot) && (
              <span className="block font-medium text-red-600 dark:text-red-400">Questo lotto non si può usare: togli la spunta.</span>
            )}
          </span>
        </label>
      ))}
      <div className={`flex flex-wrap gap-2 ${rows.length === 0 ? 'mt-2' : ''}`}>
        {hidden > 0 && (
          <Button type="button" variant="secondary" className="min-h-[44px] text-sm" aria-label={`${hidden === 1 ? 'Mostra un altro lotto' : `Mostra altri ${hidden} lotti`} di ${name}`} onClick={() => { setExpanded(true); onMoved(); }}>
            {hidden === 1 ? 'Mostra un altro' : `Mostra altri ${hidden}`}
          </Button>
        )}
        {!searching && (
          <Button type="button" variant="secondary" className="min-h-[44px] text-sm" aria-label={`Altri lotti di ${name}`} disabled={disabled} onClick={() => setSearching(true)}>
            Altri lotti
          </Button>
        )}
      </div>
      {searching && (
        <div className={`mt-2 ${SEARCH_TOUCH_CLASS} [&_button]:[overflow-wrap:anywhere]`}>
          <p className="mb-1 text-sm text-gray-600 dark:text-gray-400">Tutti i lotti, anche senza giacenza:</p>
          <RemoteSearchSelect<LotOption>
            value={null}
            label={`Cerca un lotto di ${name}`}
            placeholder="Cerca numero di lotto…"
            emptyText="Nessun lotto trovato."
            disabled={disabled}
            search={async (query) =>
              (await searchLotsOfProduct(productId, query || undefined)).map((l) => ({ id: l.id, label: l.number, hint: expiryText(l), data: l }))
            }
            onChange={(o) => o && pick(o.data)}
          />
        </div>
      )}
    </div>
  );
};
