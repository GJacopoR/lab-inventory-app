import { formatDay, toDay } from './labelDates';

/** Chi e che giorno: "da anna il 29/12/2026". Il nome manca se l'utente è stato eliminato. */
export const byText = (by: string | null | undefined, at: string) =>
  `${by ? `da ${by} ` : ''}il ${formatDay(toDay(new Date(at)))}`;

/**
 * Chi, quando e perché di un annullamento (D67): "da anna il 29/12/2026 alle 14:03: quantità sbagliata".
 * Il nome manca se l'utente è stato eliminato.
 */
export function voidedText(by: string | null | undefined, at: string, reason: string | null | undefined): string {
  const time = new Date(at).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  return `${byText(by, at)} alle ${time}${reason ? `: ${reason}` : ''}`;
}
