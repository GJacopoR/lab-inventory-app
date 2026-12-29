// Messaggi per un OCR non riuscito (D42). Il backend distingue: 422 file non elaborabile
// (cambiare file o foto), 502 l'OCR non è riuscito, 503 OCR non raggiungibile, 504 timeout.
// Prima ogni 502 diventava "Servizio temporaneamente non disponibile. Riprova più tardi.",
// anche per una foto troppo grande, dove riprovare non serve.

import { TOO_MANY_REQUESTS_MESSAGE } from './online';

export type OcrErrorKind = 'file' | 'ocr-failed' | 'unreachable' | 'timeout' | 'network' | 'other';

export interface OcrErrorInfo {
  kind: OcrErrorKind;
  message: string;
}

export function describeOcrError(err: any): OcrErrorInfo {
  const status: number | undefined = err?.response?.status;
  const detail = err?.response?.data?.detail;
  const text = typeof detail === 'string' ? detail : typeof detail?.message === 'string' ? detail.message : '';
  if (status === undefined) {
    return { kind: 'network', message: 'Server non raggiungibile: controlla la connessione e riprova.' };
  }
  if (status === 401) return { kind: 'other', message: 'Sessione scaduta: accedi di nuovo.' };
  if (status === 403) return { kind: 'other', message: 'Non hai i permessi per eseguire l\'OCR.' };
  if (status === 409) return { kind: 'other', message: text || 'Elaborazione OCR già in corso per questo documento.' };
  if (status === 404) return { kind: 'other', message: text || 'Documento non trovato.' };
  if (status === 429) return { kind: 'other', message: text || TOO_MANY_REQUESTS_MESSAGE };
  if (status >= 400 && status < 500) {
    return {
      kind: 'file',
      message: `Il file non può essere elaborato dall'OCR: ${text || 'formato o contenuto non supportato.'} Carica un'altra foto o un PDF.`,
    };
  }
  if (status === 503) {
    return {
      kind: 'unreachable',
      message: 'Servizio OCR non raggiungibile: potrebbe essere in avvio o fermo. Riprova tra qualche minuto; se continua, avvisa l\'amministratore.',
    };
  }
  if (status === 504) {
    return { kind: 'timeout', message: 'L\'OCR ha impiegato troppo tempo. Riprova; se si ripete, usa una foto più piccola o un PDF.' };
  }
  return {
    kind: 'ocr-failed',
    message: 'Il servizio OCR non è riuscito a elaborare il documento. Riprova; se si ripete, prova con un\'altra foto o con un PDF.',
  };
}
