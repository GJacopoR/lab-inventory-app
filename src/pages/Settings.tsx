import React, { useEffect, useState } from 'react';
import { Button } from '../components/ui/Button';
import { BackupCounts, countBackupData, exportBackup, restoreBackup } from '../repositories/backupRepository';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useAuth } from '../auth/AuthContext';

const COUNT_LABELS: [keyof BackupCounts, string][] = [
  ['suppliers', 'Fornitori'],
  ['products', 'Prodotti'],
  ['inventoryItems', 'Articoli di magazzino'],
  ['inventoryLots', 'Lotti'],
  ['inventoryMovements', 'Movimenti'],
  ['recipes', 'Ricette'],
  ['recipeIngredients', 'Ingredienti delle ricette'],
  ['productionBatches', 'Produzioni'],
  ['recipePreparations', 'Preparazioni (etichette)'],
  ['documents', 'Documenti'],
];

/**
 * Settings page – where the real backup is (on the server), export and restore of the legacy data
 * left in this browser (docs/data-safety.md, D56), admin actions.
 */
const Settings: React.FC = () => {
  const { logoutAll, capabilities } = useAuth();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [showConfirm, setShowConfirm] = useState(false);
  const [showLogoutAllConfirm, setShowLogoutAllConfirm] = useState(false);
  const [logoutAllLoading, setLogoutAllLoading] = useState(false);
  const [fileInputKey, setFileInputKey] = useState(0);
  /** Righe delle vecchie tabelle di questo browser; null finché non si sono contate. */
  const [counts, setCounts] = useState<BackupCounts | null>(null);
  const [countsFailed, setCountsFailed] = useState(false);

  useEffect(() => {
    countBackupData().then(setCounts).catch(() => setCountsFailed(true));
  }, []);

  const handleExport = async () => {
    setError(null);
    setSuccess(null);
    try {
      const backup = await exportBackup();
      const blob = new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lab-inventory-vecchi-dati-browser-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
      setSuccess('Vecchi dati di questo browser esportati. Il file non contiene i dati del server.');
    } catch (err: any) {
      setError(err.message || 'Errore durante l\'esportazione');
    }
  };

  const handleImport = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    setError(null);
    setSuccess(null);

    try {
      const text = await file.text();
      const data = JSON.parse(text);
      await restoreBackup(data, true);
      setSuccess('Vecchi dati ripristinati in questo browser. La pagina verrà ricaricata.');
      setTimeout(() => window.location.reload(), 1500);
    } catch (err: any) {
      setError(`Ripristino non riuscito: i vecchi dati di questo browser non sono cambiati. ${err.message ?? ''}`);
    }
  };

  const requestImportConfirm = () => {
    setShowConfirm(true);
  };

  const cancelImport = () => {
    setShowConfirm(false);
    setFileInputKey(k => k + 1); // Reset file input
  };

  const requestLogoutAllConfirm = () => {
    setShowLogoutAllConfirm(true);
  };

  const cancelLogoutAll = () => {
    setShowLogoutAllConfirm(false);
  };

  const handleLogoutAll = async () => {
    setLogoutAllLoading(true);
    setError(null);
    setSuccess(null);
    try {
      await logoutAll();
      setSuccess('Logout da tutti i dispositivi eseguito. Verrai reindirizzato al login.');
      setTimeout(() => window.location.href = '/', 1000);
    } catch (err: any) {
      const msg = err?.response?.data?.detail || err?.message || 'Errore durante il logout da tutti i dispositivi';
      if (!err?.response) {
        setError('Server non raggiungibile. Il logout locale è stato eseguito.');
        setTimeout(() => window.location.href = '/', 1000);
      } else {
        setError(msg);
      }
    } finally {
      setLogoutAllLoading(false);
      setShowLogoutAllConfirm(false);
    }
  };

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Impostazioni</h1>

        {/* Il backup vero: sul server, non da qui */}
        <section data-testid="server-backup" className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">Backup dei dati</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400">
            Prodotti, lotti, movimenti, documenti, ricette ed etichette sono sul server. Anche il backup si fa
            sul server, non da questa pagina: se ne occupa chi gestisce l'installazione, con il
            comando <code className="whitespace-nowrap font-mono text-gray-900 dark:text-white">./inventory backup</code>.
            La data dell'ultimo backup si vede con <code className="whitespace-nowrap font-mono text-gray-900 dark:text-white">./inventory status</code>.
          </p>
        </section>

        {/* Vecchi dati di questo browser: export */}
        <section data-testid="legacy-data" className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">Vecchi dati di questo browser</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Le prime versioni dell'app salvavano i dati nel browser di ogni dispositivo. L'app non usa più quelli
            rimasti qui: la pagina Migrazione dati copia sul server fornitori, prodotti, ricette ed etichette, il
            resto si conserva solo con questo file.{' '}
            <strong>Il file non è un backup dell'app: non contiene i dati del server.</strong>
          </p>
          {counts && (
            <div data-testid="legacy-counts" className="text-sm text-gray-900 dark:text-white mb-4">
              <p className="mb-1">
                {Object.values(counts).every((n) => n === 0)
                  ? 'In questo browser non ci sono vecchi dati: non c\'è nulla da esportare.'
                  : 'In questo browser ci sono:'}
              </p>
              <ul className="grid grid-cols-1 sm:grid-cols-2 gap-x-6">
                {COUNT_LABELS.map(([table, label]) => (
                  <li key={table}>{label}: <strong>{counts[table]}</strong></li>
                ))}
              </ul>
            </div>
          )}
          {countsFailed && (
            <p className="text-sm text-amber-700 dark:text-amber-300 mb-4">
              Impossibile leggere i vecchi dati di questo browser.
            </p>
          )}
          <Button variant="secondary" onClick={handleExport}>
            Esporta i vecchi dati
          </Button>
        </section>

        {/* Restore section */}
        <section className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">Ripristina i vecchi dati di questo browser</h2>
          <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
            Riprende un file esportato da questa pagina. <strong>Attenzione:</strong> sostituisce tutti i vecchi dati
            di questo browser. I dati del server non cambiano mai.
          </p>

          {showConfirm ? (
            <div className="border border-red-200 bg-red-50 dark:bg-red-900/20 rounded-lg p-4 mb-4 animate-fade-fast">
              <p className="text-sm text-red-700 dark:text-red-300 mb-3">
                Sei sicuro? I vecchi dati di questo browser verranno sostituiti da quelli del file. I dati del server
                non cambiano.
              </p>
              <div className="flex gap-2">
                <Button variant="secondary" onClick={cancelImport}>Annulla</Button>
                <Button variant="primary" onClick={() => {
                  // Trigger file input click
                  document.getElementById('restore-file-input')?.click();
                }}>
                  Conferma e scegli file
                </Button>
              </div>
            </div>
          ) : (
            <Button variant="secondary" onClick={requestImportConfirm}>
              Ripristina i vecchi dati
            </Button>
          )}

          <input
            key={fileInputKey}
            id="restore-file-input"
            type="file"
            accept=".json,application/json"
            onChange={handleImport}
            className="hidden"
          />
        </section>

        {/* Admin: Logout da tutti i dispositivi */}
        {capabilities.canAccessSettings && (
          <section className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
            <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">Sicurezza</h2>
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
              Termina tutte le sessioni attive per questo utente su tutti i dispositivi.
              Utile se hai perso un dispositivo o sospetti accessi non autorizzati.
            </p>

            {showLogoutAllConfirm ? (
              <div className="border border-red-200 bg-red-50 dark:bg-red-900/20 rounded-lg p-4 mb-4 animate-fade-fast">
                <p className="text-sm text-red-700 dark:text-red-300 mb-3">
                  Sei sicuro? Tutte le sessioni (incluso questo dispositivo) verranno terminate.
                </p>
                <div className="flex gap-2">
                  <Button variant="secondary" onClick={cancelLogoutAll} disabled={logoutAllLoading}>Annulla</Button>
                  <Button variant="primary" onClick={handleLogoutAll} disabled={logoutAllLoading}>
                    {logoutAllLoading ? 'Uscita…' : 'Conferma logout da tutti i dispositivi'}
                  </Button>
                </div>
              </div>
            ) : (
              <Button variant="secondary" onClick={requestLogoutAllConfirm}>
                Logout da tutti i dispositivi
              </Button>
            )}
          </section>
        )}

        {/* Feedback */}
        {error && <p className="text-red-600 dark:text-red-400 mt-2 animate-fade-fast">{error}</p>}
        {success && <p className="text-green-600 dark:text-green-400 mt-2 animate-fade-fast">{success}</p>}
      </div>
    </AnimatedPage>
  );
};

export default Settings;