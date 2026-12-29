import React, { useRef, useState } from 'react';
import { Modal } from './ui/Modal';
import { Button } from './ui/Button';
import { isOffline } from '../util/online';
import { describeApiError } from '../repositories/recipeBackendRepository';

const REASON_MIN = 3;
const REASON_MAX = 500;

const TEXTS = {
  movimento: {
    title: 'Annulla movimento',
    effect: "Il movimento resta nell'elenco con il motivo, ma non conta più: la giacenza viene ricalcolata. Non si può tornare indietro.",
    notSent: 'Il telefono non è in rete: movimento non annullato. Riprova quando torna la connessione.',
    maybeVoided: "Il movimento potrebbe essere già annullato. Chiudi questa finestra e controlla l'elenco prima di riprovare.",
    failed: 'Impossibile annullare il movimento',
  },
  preparazione: {
    title: 'Annulla preparazione',
    effect: "La preparazione resta nell'archivio con il motivo, ma la sua etichetta non si può più stampare: togli quelle già stampate. Le giacenze non cambiano. Non si può tornare indietro.",
    notSent: 'Il telefono non è in rete: preparazione non annullata. Riprova quando torna la connessione.',
    maybeVoided: "La preparazione potrebbe essere già annullata. Chiudi questa finestra e controlla l'archivio prima di riprovare.",
    failed: 'Impossibile annullare la preparazione',
  },
};

interface VoidDialogProps {
  what: keyof typeof TEXTS;
  /** Che cosa si sta annullando: coppie voce e valore. */
  summary: [string, string][];
  /** Invia l'annullamento; se il server rifiuta o non risponde la promessa fallisce. */
  onConfirm: (reason: string) => Promise<void>;
  /** `failed`: c'è stato almeno un tentativo non riuscito, l'elenco sotto può essere vecchio. */
  onClose: (failed: boolean) => void;
}

/**
 * Annullamento con motivo di un movimento o di una preparazione (D67). Come "Nuovo movimento": gli errori
 * restano nella finestra con il motivo già scritto, un solo invio per volta, durante l'invio non si chiude.
 * Si monta all'apertura, così riparte sempre vuota.
 */
export const VoidDialog: React.FC<VoidDialogProps> = ({ what, summary, onConfirm, onClose }) => {
  const texts = TEXTS[what];
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  // Blocca il secondo tocco anche prima che il pulsante risulti disabilitato.
  const sendingRef = useRef(false);
  const failed = useRef(false);
  // Un tentativo è partito senza risposta: da qui in poi "non annullato" non è più certo.
  const unconfirmed = useRef(false);

  const close = () => {
    if (!sendingRef.current) onClose(failed.current);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sendingRef.current) return;
    const text = reason.trim();
    if (text.length < REASON_MIN) {
      setError(`Scrivi il motivo: servono almeno ${REASON_MIN} caratteri.`);
      return;
    }
    if (isOffline()) {
      setError(unconfirmed.current ? `Il telefono non è in rete. ${texts.maybeVoided}` : texts.notSent);
      return;
    }
    sendingRef.current = true;
    setSending(true);
    setError(null);
    try {
      await onConfirm(text);
    } catch (err: any) {
      failed.current = true;
      if (err?.response && err.response.status < 500) {
        setError(describeApiError(err, texts.failed));
      } else {
        unconfirmed.current = true;
        setError(`Il server non ha confermato. ${texts.maybeVoided}`);
      }
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  };

  return (
    <Modal isOpen onClose={close} title={texts.title} size="sm">
      <form onSubmit={submit} className="space-y-4" data-testid="void-dialog">
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 text-sm text-gray-600 dark:text-gray-300">
          {summary.map(([label, value]) => (
            <React.Fragment key={label}>
              <dt>{label}</dt>
              <dd className="break-words font-medium text-gray-900 dark:text-white">{value}</dd>
            </React.Fragment>
          ))}
        </dl>
        <p className="text-sm text-gray-600 dark:text-gray-300">{texts.effect}</p>
        <div>
          <label htmlFor="void-reason" className="block text-sm font-medium mb-1 text-gray-700 dark:text-gray-300">
            Motivo *
          </label>
          <textarea
            id="void-reason"
            rows={3}
            maxLength={REASON_MAX}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            readOnly={sending}
            placeholder="Es. quantità sbagliata"
            className="w-full px-3 py-2 text-base border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          />
        </div>
        {error && (
          <p role="alert" data-testid="void-error" className="p-3 bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg text-red-800 dark:text-red-200 text-sm">
            {error}
          </p>
        )}
        {/* Sul telefono uno sopra l'altro a tutta larghezza: affiancati non ci stanno. */}
        <div className="flex flex-col-reverse gap-2 pt-2 sm:flex-row sm:justify-end">
          <Button type="button" variant="secondary" onClick={close} disabled={sending} className="h-11">
            Non annullare
          </Button>
          <Button type="submit" variant="primary" disabled={sending} className="h-11">
            {sending ? 'Annullamento…' : texts.title}
          </Button>
        </div>
      </form>
    </Modal>
  );
};
