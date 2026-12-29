/**
 * Numeri di lotto cercati senza badare a maiuscole, spazi, trattini (anche lunghi), barre, punti e
 * trattini bassi (D69): "AB-1234/5" sul sacco è "ab 12345" al telefono. Stesso elenco in
 * backend/app/lot_numbers.py.
 */
export const plainNumber = (text: string) => text.replace(/[ \u00a0\-\u2013\u2014/._]/g, '').toLowerCase();

/** Lettere e cifre minime per cercare in Tracciabilità. */
export const LOT_SEARCH_MIN_CHARS = 2;

/** Ricerca di un numero nella pagina Tracciabilità, o null se è troppo corto. */
export const lotSearchLink = (number: string) =>
  plainNumber(number).length < LOT_SEARCH_MIN_CHARS ? null : `/traceability?${new URLSearchParams({ q: number.trim() })}`;
