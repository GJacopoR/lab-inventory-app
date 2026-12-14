import React, { useEffect, useState } from 'react';
import { Button } from './Button';

/**
 * Banner "Nuova versione disponibile" (registerType 'prompt').
 * - Compare se un service worker nuovo è in attesa al caricamento OPPURE se finisce di
 *   installarsi mentre l'app è aperta (prima solo il primo caso: su un telefono serviva
 *   chiudere e riaprire l'app per vederlo).
 * - "Aggiorna ora" attiva il nuovo service worker (SKIP_WAITING) e ricarica la pagina quando
 *   prende il controllo, così l'app nuova è subito in uso (prima la pagina restava vecchia).
 * Procedura per i telefoni: docs/pwa-and-deploy.md, "Aggiornare il service worker sui telefoni".
 */
export const UpdatePrompt: React.FC = () => {
  const [showPrompt, setShowPrompt] = useState(false);

  useEffect(() => {
    if (!('serviceWorker' in navigator)) return;
    let active = true;
    const watch = (reg: ServiceWorkerRegistration | undefined) => {
      if (!reg || !active) return;
      // Un controller esiste solo se l'app era già installata: al primo avvio niente banner.
      if (reg.waiting && navigator.serviceWorker.controller) setShowPrompt(true);
      reg.addEventListener('updatefound', () => {
        const installing = reg.installing;
        installing?.addEventListener('statechange', () => {
          if (active && installing.state === 'installed' && navigator.serviceWorker.controller) {
            setShowPrompt(true);
          }
        });
      });
    };
    navigator.serviceWorker.getRegistration().then(watch).catch(() => undefined);
    return () => {
      active = false;
    };
  }, []);

  const handleUpdate = () => {
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
      navigator.serviceWorker.getRegistration().then((reg) => {
        reg?.waiting?.postMessage({ type: 'SKIP_WAITING' });
      });
    }
    setShowPrompt(false);
  };

  if (!showPrompt) return null;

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
