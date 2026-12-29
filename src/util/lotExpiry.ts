/** Scadenza di un lotto di magazzino, in parole (D66, D69). */
import { formatDay, localToday, toDay } from './labelDates';

interface LotExpiry {
  expiryDate: string | null;
  noExpiry: boolean;
  /** Scaduto oggi; assente = non si dice. */
  expired?: boolean;
}

/** Giorno di scadenza AAAA-MM-GG, quello mostrato nelle altre pagine. */
const expiryDay = (iso: string) => toDay(new Date(iso));

export function expiryText({ expiryDate, noExpiry, expired }: LotExpiry): string {
  if (!expiryDate) return noExpiry ? 'Senza scadenza' : 'Scadenza non indicata';
  const verb = expired === undefined ? 'Scadenza' : expired ? 'Scaduto il' : 'Scade il';
  return `${verb} ${formatDay(expiryDay(expiryDate))}`;
}

/** Un lotto è scaduto dal giorno dopo la scadenza. */
export const expiredToday = (expiryDate: string | null | undefined) => !!expiryDate && expiryDay(expiryDate) < localToday();

/**
 * Lotto già scaduto il giorno della produzione (AAAA-MM-GG), come lo registra il server: uno scaduto
 * dopo non è un problema.
 */
export const expiredOn = (lot: LotExpiry, day: string) =>
  lot.expired === true && !!lot.expiryDate && expiryDay(lot.expiryDate) < day;
