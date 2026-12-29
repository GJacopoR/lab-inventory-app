import React, { useEffect, useState } from 'react';
import { Button } from './Button';
import { applyAppUpdate, checkForAppUpdate, useAppUpdate } from '../../util/appUpdate';

/** Intervallo minimo tra due controlli quando l'app torna in primo piano. */
const AUTO_CHECK_INTERVAL_MS = 5 * 60_000;

/**
 * Banner "Nuova versione disponibile" (registerType 'prompt').
 * - Compare se un service worker nuovo è in attesa al caricamento OPPURE se finisce di
 *   installarsi mentre l'app è aperta (prima solo il primo caso: su un telefono serviva
 *   chiudere e riaprire l'app per vederlo).
 * - Il controllo parte all'avvio e ogni volta che l'app torna visibile, al massimo ogni 5
 *   minuti (D62): un'app tenuta aperta per giorni non chiedeva mai se c'era una versione nuova.
 * - "Aggiorna ora" attiva il nuovo service worker (SKIP_WAITING) e ricarica la pagina quando
 *   prende il controllo, così l'app nuova è subito in uso (prima la pagina restava vecchia).
 * Procedura per i telefoni: docs/pwa-and-deploy.md, "Aggiornare il service worker sui telefoni".
 */
export const UpdatePrompt: React.FC = () => {
  const update = useAppUpdate();
  const [accepted, setAccepted] = useState(false);

  useEffect(() => {
    let last = -Infinity;
    const check = () => {
      if (document.visibilityState !== 'visible' || Date.now() - last < AUTO_CHECK_INTERVAL_MS) return;
      last = Date.now();
      checkForAppUpdate();
    };
    check();
    document.addEventListener('visibilitychange', check);
    return () => document.removeEventListener('visibilitychange', check);
  }, []);

  const handleUpdate = () => {
    applyAppUpdate();
    setAccepted(true);
  };

  if (update !== 'ready' || accepted) return null;

  return (
    <div className="fixed bottom-4 left-4 right-4 z-40 bg-white dark:bg-brand-800 border border-primary-200 dark:border-primary-700 rounded-lg shadow-lg p-4 flex items-center justify-between">
      <span className="text-sm text-gray-700 dark:text-gray-300">
        🔄 Nuova versione disponibile
      </span>
      <Button variant="primary" className="px-3 py-1 text-sm" onClick={handleUpdate}>
        Aggiorna ora
      </Button>
    </div>
  );
};
