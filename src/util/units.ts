/**
 * Unità delle quantità di magazzino (audit D47): lotti e movimenti sono sempre nell'unità del
 * prodotto. Stesse regole di backend/app/units.py, che resta il controllo decisivo: qui servono
 * per mostrare la quantità che verrà caricata e per avvisare prima dell'invio.
 */
const UNITS: Record<string, { kind: 'peso' | 'volume' | 'pezzi'; factor: number }> = {
  kg: { kind: 'peso', factor: 1000 },
  g: { kind: 'peso', factor: 1 },
  l: { kind: 'volume', factor: 1000 },
  ml: { kind: 'volume', factor: 1 },
  pz: { kind: 'pezzi', factor: 1 },
};

// L'unità di un prodotto è testo libero: scritture comuni della stessa unità.
const ALIASES: Record<string, string> = {
  'kg.': 'kg', chilogrammi: 'kg', chilogrammo: 'kg',
  gr: 'g', 'gr.': 'g', 'g.': 'g', grammi: 'g', grammo: 'g',
  lt: 'l', 'lt.': 'l', 'l.': 'l', litri: 'l', litro: 'l',
  'ml.': 'ml', millilitri: 'ml',
  'pz.': 'pz', pezzi: 'pz', pezzo: 'pz',
};

export function canonicalUnit(unit: string): string {
  const value = unit.trim().toLowerCase();
  return ALIASES[value] ?? value;
}

export function isKnownUnit(unit: string): boolean {
  return canonicalUnit(unit) in UNITS;
}

export type Conversion = { ok: true; quantity: number } | { ok: false; reason: 'unit' | 'decimals' };

/** Quantità nell'unità di arrivo, con al massimo 3 decimali. */
export function convertQuantity(quantity: number, fromUnit: string, toUnit: string): Conversion {
  const from = canonicalUnit(fromUnit);
  const to = canonicalUnit(toUnit);
  if (from === to) return { ok: true, quantity };
  if (!(from in UNITS) || !(to in UNITS) || UNITS[from].kind !== UNITS[to].kind) return { ok: false, reason: 'unit' };
  const converted = (quantity * UNITS[from].factor) / UNITS[to].factor;
  const rounded = Math.round(converted * 1000) / 1000;
  if (Math.abs(converted - rounded) > 1e-9 * Math.max(1, Math.abs(converted))) return { ok: false, reason: 'decimals' };
  return { ok: true, quantity: rounded };
}
