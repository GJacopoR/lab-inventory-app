/**
 * Quantità scritte e mostrate all'utente (audit D50): virgola o punto come separatore dei
 * decimali, al massimo 3 decimali (colonne numeric(14,3)), nessun separatore delle migliaia.
 * A schermo sempre con la virgola.
 */
export const QUANTITY_DECIMALS = 3;

export type ParsedDecimal = { ok: true; value: number } | { ok: false; reason: 'empty' | 'format' | 'decimals' };

/** Testo digitato → numero. "1," vale 1 e ",5" vale 0,5: sono testi a metà digitazione. */
export function parseDecimal(text: string): ParsedDecimal {
  const value = text.trim();
  if (!value) return { ok: false, reason: 'empty' };
  if (!/^(\d+([.,]\d*)?|[.,]\d+)$/.test(value)) return { ok: false, reason: 'format' };
  if ((value.split(/[.,]/)[1] ?? '').length > QUANTITY_DECIMALS) return { ok: false, reason: 'decimals' };
  return { ok: true, value: Number(value.replace(',', '.')) };
}

/** Senza il rumore della virgola mobile: 1.1 - 1 → 0.1. */
export function roundQuantity(value: number): number {
  return Math.round(value * 1000) / 1000;
}

/**
 * 0.5 → "0,5"; 1500 → "1500" (mai "1.500", che riletto varrebbe 1,5). Una quantità assente nei
 * dati di un'etichetta resta vuota, senza far cadere la pagina.
 */
export function formatDecimal(value: number | null | undefined): string {
  return value?.toLocaleString('it-IT', { maximumFractionDigits: QUANTITY_DECIMALS, useGrouping: false }) ?? '';
}
