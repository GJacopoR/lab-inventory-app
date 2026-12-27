import { TOO_MANY_REQUESTS_MESSAGE } from '../util/online';

/**
 * Classificazione degli errori di autenticazione e di rete (D14).
 *
 * Un 401 non è "offline": significa sessione assente o scaduta. Offline è solo l'assenza di
 * risposta (rete, timeout). Un 5xx è il server che risponde male. Ogni caso ha un messaggio
 * comprensibile per l'utente, senza dettagli interni.
 */
export type AuthErrorKind = 'unauthorized' | 'forbidden' | 'rate_limited' | 'offline' | 'server' | 'other';

export function classifyAuthError(error: any): AuthErrorKind {
  const status: number | undefined = error?.response?.status;
  if (status === undefined) return error?.isAxiosError || error?.request || error?.code ? 'offline' : 'other';
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server';
  return 'other';
}

export const OFFLINE_MESSAGE = 'Server non raggiungibile. Verifica la connessione e riprova.';
export const SESSION_EXPIRED_MESSAGE = 'Sessione scaduta: accedi di nuovo.';

/** Messaggio per un errore di login. */
export function loginErrorMessage(error: any): string {
  const detail = error?.response?.data?.detail;
  const text = typeof detail === 'string' && detail.length < 300 ? detail : undefined;
  switch (classifyAuthError(error)) {
    case 'unauthorized':
      return 'Credenziali non valide.';
    case 'forbidden':
      return text ?? 'Utente disattivato.';
    case 'rate_limited': {
      const retry = Number(error?.response?.headers?.['retry-after']);
      if (text) return text;
      return Number.isFinite(retry) && retry > 0
        ? `Troppi tentativi di accesso falliti: riprova tra ${Math.ceil(retry / 60)} minuti.`
        : TOO_MANY_REQUESTS_MESSAGE; // senza dettaglio né Retry-After è il limite di nginx (D57)
    }
    case 'offline':
      return OFFLINE_MESSAGE;
    case 'server':
      return `Il server non risponde correttamente (HTTP ${error.response.status}). Riprova tra poco.`;
    default:
      return error?.response?.status === 422 ? 'Inserisci nome utente e password.' : text ?? 'Accesso non riuscito.';
  }
}

/** Messaggio per lo stato di connessione (avvio, refresh, banner). */
export function connectionErrorMessage(error: any): string {
  const kind = classifyAuthError(error);
  if (kind === 'rate_limited') return TOO_MANY_REQUESTS_MESSAGE;
  return kind === 'server'
    ? `Il server non risponde correttamente (HTTP ${error.response.status}). Riprova tra poco.`
    : OFFLINE_MESSAGE;
}
