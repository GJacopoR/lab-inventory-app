/**
 * Chi, quando e perché di un annullamento (D67): "da anna il 29/12/2026 alle 14:03: quantità sbagliata".
 * Il nome manca se l'utente è stato eliminato.
 */
export function voidedText(by: string | null | undefined, at: string, reason: string | null | undefined): string {
  const when = new Date(at);
  const day = when.toLocaleDateString('it-IT', { day: '2-digit', month: '2-digit', year: 'numeric' });
  const time = when.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  return `${by ? `da ${by} ` : ''}il ${day} alle ${time}${reason ? `: ${reason}` : ''}`;
}
