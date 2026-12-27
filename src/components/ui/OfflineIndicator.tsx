import React, { useEffect, useState } from 'react';

/**
 * Lightweight offline indicator component.
 * Shows a banner when the browser is offline; auto-hides when the connection returns.
 * No write queue and no synchronisation: every page reads and writes through the server (D56).
 * In the page flow, not fixed: at the top it covered the mobile header and the menu button.
 */
export const OfflineIndicator: React.FC = () => {
  const [isOffline, setIsOffline] = useState(!navigator.onLine);

  useEffect(() => {
    const goOffline = () => setIsOffline(true);
    const goOnline = () => setIsOffline(false);

    window.addEventListener('offline', goOffline);
    window.addEventListener('online', goOnline);

    return () => {
      window.removeEventListener('offline', goOffline);
      window.removeEventListener('online', goOnline);
    };
  }, []);

  if (!isOffline) return null;

  return (
    <div role="status" data-testid="offline-banner" className="mb-4 p-3 bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg text-amber-800 dark:text-amber-200 text-sm">
      Sei offline. Quello che vedi può non essere aggiornato e non puoi salvare nulla finché non torna la connessione.
    </div>
  );
};