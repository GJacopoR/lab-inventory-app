import { useRef, useState } from 'react';
import { PreparationView, describeApiError, getPreparationBackend } from '../repositories/recipeBackendRepository';
import { voidedText } from '../util/voidedText';

/** Una rilettura riuscita vale per questo tempo: la stampa parte subito, dentro il tocco (come in D62). */
export const LABEL_CHECK_FRESH_MS = 60_000;

const NO_ANSWER =
  'Il server non risponde: non si può controllare se questa etichetta è ancora valida, quindi per ora non si stampa. ' +
  'Controlla la connessione e tocca «Stampa etichetta» per riprovare.';

/** Controllo sul server della preparazione in anteprima. */
export interface LabelCheck {
  reading: boolean;
  /** Ultima lettura non riuscita: non si sa se l'etichetta è ancora valida. */
  error: string | null;
  isFresh: () => boolean;
  /** Rilegge la preparazione: true = ancora valida, si può stampare. */
  read: () => Promise<boolean>;
}

/**
 * Anteprima di una preparazione scelta da un elenco (Etichette, dettaglio ricetta). L'elenco può essere
 * vecchio e intanto un altro telefono può averla annullata (D67): si rilegge all'apertura e, dopo un
 * minuto, anche al tocco di "Stampa etichetta". Senza risposta non si stampa, come per l'archivio, che
 * senza server non si apre. `onRead` riceve la preparazione riletta, per aggiornare l'elenco.
 */
export function useLabelPreview(onRead: (fresh: PreparationView) => void) {
  const [preparation, setPreparation] = useState<PreparationView | null>(null);
  const [reading, setReading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const readAt = useRef(-Infinity);
  // Conta solo l'ultima lettura: una risposta arrivata dopo la chiusura non riapre l'anteprima.
  const lastRequest = useRef(0);

  const read = async (id: number): Promise<boolean> => {
    const request = ++lastRequest.current;
    setReading(true);
    setError(null);
    try {
      const fresh = await getPreparationBackend(id);
      onRead(fresh);
      if (request !== lastRequest.current) return false;
      readAt.current = Date.now();
      setPreparation(fresh);
      setReading(false);
      return !fresh.voidedAt;
    } catch (err: any) {
      if (request !== lastRequest.current) return false;
      setError(err?.response ? describeApiError(err, "Impossibile controllare se l'etichetta è ancora valida") : NO_ANSWER);
      setReading(false);
      return false;
    }
  };

  const open = (view: PreparationView) => {
    lastRequest.current++;
    readAt.current = -Infinity;
    setPreparation(view);
    setReading(false);
    setError(null);
    if (!view.voidedAt) read(view.id); // un annullamento non si disfa: niente da controllare
  };

  const close = () => {
    lastRequest.current++;
    setPreparation(null);
  };

  const check: LabelCheck = {
    reading,
    error,
    isFresh: () => Date.now() - readAt.current < LABEL_CHECK_FRESH_MS,
    read: async () => preparation !== null && read(preparation.id),
  };

  return {
    preparation,
    check,
    open,
    close,
    /** Proprietà di LabelPreviewModal, tranne `onClose`. */
    modal: {
      isOpen: preparation !== null,
      preparation: preparation?.label ?? null,
      voided: preparation?.voidedAt
        ? voidedText(preparation.voidedByName, preparation.voidedAt, preparation.voidReason)
        : null,
      check,
    },
  };
}
