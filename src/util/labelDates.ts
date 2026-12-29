/**
 * Data di produzione e scadenza dell'etichetta in giorni di calendario AAAA-MM-GG (audit D43).
 * Stesse regole di backend/app/api/v1/recipes.py (expiry_date e _label_expiry), che resta il
 * controllo decisivo: qui servono per mostrare la scadenza prima della conferma. Il giorno è quello
 * del telefono, mai quello UTC: `toISOString()` dopo la mezzanotte italiana dà ancora il giorno prima.
 */
import type { ShelfLifePreset } from '../domain/recipeTypes';

/** Data di produzione più vecchia ammessa, in giorni. */
const MAX_PRODUCTION_AGE_DAYS = 366;

export function toDay(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** Il giorno di oggi sul dispositivo. */
export function localToday(): string {
  return toDay(new Date());
}

/** `day` più `days` giorni di calendario. Mezzogiorno: il cambio dell'ora non sposta il giorno. */
export function addDays(day: string, days: number): string {
  const [y, m, d] = day.split('-').map(Number);
  return toDay(new Date(y, m - 1, d + days, 12));
}

/** Prima data di produzione ammessa. */
export function oldestProductionDay(today: string): string {
  return addDays(today, -MAX_PRODUCTION_AGE_DAYS);
}

/** Scadenza: +3 giorni, +7 giorni o +2 anni (29/2 → 28/2). */
export function labelExpiry(producedAt: string, preset: ShelfLifePreset): string {
  if (preset === '3_days') return addDays(producedAt, 3);
  if (preset === '7_days') return addDays(producedAt, 7);
  const [y, m, d] = producedAt.split('-');
  return `${Number(y) + 2}-${m}-${m === '02' && d === '29' ? '28' : d}`;
}

/** Problema della data di produzione, da mostrare accanto al campo; null se va bene. */
export function productionDateError(producedAt: string, today: string): string | null {
  if (!producedAt) return 'Indica la data di produzione.';
  if (producedAt > today) return 'La data di produzione non può essere nel futuro.';
  if (producedAt < oldestProductionDay(today)) return "La data di produzione è di oltre un anno fa: controlla l'anno.";
  return null;
}

/** AAAA-MM-GG → GG/MM/AAAA. */
export function formatDay(day: string): string {
  return day.split('-').reverse().join('/');
}
