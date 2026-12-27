import React, { useEffect, useId, useState } from 'react';
import { formatDecimal, parseDecimal, roundQuantity } from '../../util/decimal';

interface NumberStepperProps {
  value: number;
  /** Riceve 0 quando il testo è vuoto o non valido, mai il numero di prima. */
  onChange: (value: number) => void;
  min?: number;
  max?: number;
  step?: number;
  unit?: string;
  disabled?: boolean;
  className?: string;
  /** Nome accessibile del campo: diverso per ogni campo della pagina. */
  label?: string;
}

/**
 * Quantità con i pulsanti - e + (D50). Campo di testo con la tastiera decimale: con
 * `type="number"` e passo 1 il browser rifiutava 0,5 all'invio del modulo. Mentre si scrive
 * resta il testo digitato; all'uscita dal campo si riscrive in forma normale ("0.50" → "0,5").
 */
export const NumberStepper: React.FC<NumberStepperProps> = ({
  value,
  onChange,
  min = 0,
  max,
  step = 1,
  unit,
  disabled = false,
  className = '',
  label = 'Quantità',
}) => {
  const [text, setText] = useState(() => formatDecimal(value));
  const hintId = useId();

  /** Numero da riferire al modulo e, se il testo non va bene, che cosa correggere. */
  const read = (typed: string): { number: number; hint?: string } => {
    const parsed = parseDecimal(typed);
    if (!parsed.ok) return { number: 0, hint: parsed.reason === 'decimals' ? 'Al massimo 3 decimali' : 'Scrivi un numero, es. 0,5' };
    if (parsed.value < min) return { number: 0, hint: `Minimo ${formatDecimal(min)}` };
    if (max !== undefined && parsed.value > max) return { number: 0, hint: `Massimo ${formatDecimal(max)}` };
    return { number: parsed.value };
  };
  const { hint } = read(text);

  // Valore cambiato da fuori (es. ricetta caricata): si riscrive il testo. Se è quello appena
  // riferito dal campo, il testo resta com'è ("1," mentre si scrive "1,5").
  useEffect(() => {
    if (read(text).number !== value) setText(formatDecimal(value));
  }, [value]);

  const report = (typed: string) => {
    setText(typed);
    onChange(read(typed).number);
  };

  const stepBy = (delta: number) => {
    const next = Math.max(min, roundQuantity(value + delta));
    report(formatDecimal(max === undefined ? next : Math.min(max, next)));
  };

  const buttonClass =
    'shrink-0 w-11 h-11 rounded-lg bg-gray-200 dark:bg-brand-700 text-gray-700 dark:text-gray-300 hover:bg-gray-300 dark:hover:bg-brand-600 disabled:opacity-50 disabled:cursor-not-allowed text-lg font-bold';

  return (
    <div className={className}>
      <div className="flex items-center gap-1 md:gap-2">
        <button
          type="button"
          onClick={() => stepBy(-step)}
          disabled={disabled || value <= min}
          className={buttonClass}
          aria-label={`Diminuisci: ${label}`}
        >
          -
        </button>
        <input
          type="text"
          inputMode="decimal"
          autoComplete="off"
          value={text}
          onChange={(e) => report(e.target.value)}
          // Il valore proposto si sostituisce scrivendo: un 5 battuto davanti allo 0 dava 50.
          onFocus={(e) => e.target.select()}
          onBlur={() => {
            if (!hint) setText(formatDecimal(value));
          }}
          disabled={disabled}
          className={`w-20 min-w-0 min-h-[44px] px-1 py-1.5 border ${hint ? 'border-red-500 dark:border-red-400' : 'border-gray-300 dark:border-brand-600'} rounded-lg bg-white dark:bg-brand-700 text-gray-900 dark:text-white text-center font-semibold`}
          aria-label={label}
          aria-invalid={hint ? true : undefined}
          aria-describedby={hint ? hintId : undefined}
        />
        {unit && <span className="text-sm text-gray-600 dark:text-gray-400">{unit}</span>}
        <button
          type="button"
          onClick={() => stepBy(step)}
          disabled={disabled || (max !== undefined && value >= max)}
          className={buttonClass}
          aria-label={`Aumenta: ${label}`}
        >
          +
        </button>
      </div>
      {hint && <p id={hintId} className="mt-1 text-xs text-red-600 dark:text-red-400">{hint}</p>}
    </div>
  );
};
