/** Rileva se il browser è attualmente offline. */
export function isOffline(): boolean {
  return typeof navigator !== 'undefined' && !navigator.onLine;
}

/** 429 senza messaggio del server: è il limite di nginx, valido per tutto il laboratorio (D57). */
export const TOO_MANY_REQUESTS_MESSAGE = 'Troppe richieste in poco tempo: attendi qualche secondo e riprova.';

/** Converte un errore API in un messaggio utente chiaro, senza esporre dettagli interni. */
export function apiErrorMessage(error: any, fallback: string): string {
  if (!error) return fallback;
  const status = error?.response?.status;
  const detail = error?.response?.data?.detail;
  if (status === 422) return detail ? `Dati non validi: ${String(detail)}` : fallback;
  if (status === 502) return 'Servizio temporaneamente non disponibile. Riprova più tardi.';
  if (status === 504) return 'Il server ha impiegato troppo tempo. Riprova più tardi.';
  if (status === 500) return 'Errore del server. Riprova più tardi.';
  if (detail && typeof detail === 'string' && detail.length < 200) return detail;
  // Errori strutturati del backend (es. 409 insufficient_stock, product_in_use,
  // integrity_conflict): { code, message, ... }.
  if (detail && typeof detail === 'object' && typeof detail.message === 'string' && detail.message.length < 300) {
    return detail.message;
  }
  if (status === 429) return TOO_MANY_REQUESTS_MESSAGE;
  return fallback;
}
