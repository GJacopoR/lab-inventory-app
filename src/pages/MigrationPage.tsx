import React, { useState } from 'react';
import { Button } from '../components/ui/Button';
import { AnimatedPage } from '../components/ui/PageHeader';
import { useAuth } from '../auth/AuthContext';
import { runMigration, getLastMigrationReport, clearMigrationReport, type MigrationReport } from '../repositories/migrationRepository';
import { importLocalRecipes, type RecipeImportReport } from '../repositories/recipeImportRepository';
import { describeApiError } from '../repositories/recipeBackendRepository';

/**
 * MigrationPage – admin-only page to migrate Dexie (IndexedDB) suppliers
 * and products to the PostgreSQL backend.
 *
 * Never overwrites, never deletes, never modifies Dexie records.
 * Creates only records that are surely new; reports created / alreadyPresent
 * / conflict / error categories.
 */
const MigrationPage: React.FC = () => {
  const { capabilities } = useAuth();
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<MigrationReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const handleRunMigration = async () => {
    setError(null);
    setSuccess(null);
    setReport(null);
    setRunning(true);
    try {
      const res = await runMigration();
      setReport(res);
      if (res.errors.length > 0 || res.conflicts.length > 0) {
        setError('Migrazione completata con conflitti o errori. Vedi il report sotto.');
      } else if (res.suppliersCreated === 0 && res.productsCreated === 0) {
        setSuccess('Nessun nuovo record da creare. Tutti i dati erano già presenti nel backend.');
      } else {
        setSuccess(
          `Migrazione completata: ${res.suppliersCreated} fornitori e ${res.productsCreated} prodotti creati nel backend.`
        );
      }
    } catch (err: any) {
      setError(err?.message || 'Errore imprevisto durante la migrazione');
    } finally {
      setRunning(false);
    }
  };

  const handleLoadReport = () => {
    const r = getLastMigrationReport();
    setReport(r);
  };

  const handleClearReport = () => {
    clearMigrationReport();
    setReport(null);
    setError(null);
    setSuccess(null);
  };

  const lastReport = report || getLastMigrationReport();

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Migrazione dati nel backend</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          Copia i fornitori e i prodotti dai vecchi dati di questo browser (IndexedDB) nel
          database del backend PostgreSQL. I record già presenti non vengono
          duplicati; i dati locali non vengono mai modificati né cancellati.
        </p>

        {capabilities.canAccessSettings ? (
          <>
            {/* Azione */}
            <section className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
                Esegui migrazione
              </h2>
              <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                Legge fornitori e prodotti da IndexedDB, li confronta con il
                backend e crea solo quelli assenti. Operazione idempotente:
                può essere ripetuta senza creare duplicati.
              </p>
              <Button
                variant="primary"
                onClick={handleRunMigration}
                disabled={running}
                className="w-auto"
              >
                {running ? 'Esecuzione in corso…' : 'Esegui migrazione'}
              </Button>
            </section>

            {/* Report */}
            {lastReport && (
              <section className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">
                  Report migrazione
                </h2>
                <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
                  Ultima esecuzione: <span className="font-mono text-xs">{new Date(lastReport.timestamp).toLocaleString()}</span>
                  ({lastReport.durationMs} ms)
                </p>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
                  <StatTile label="Fornitori esaminati" value={lastReport.suppliersExamined} />
                  <StatTile label="Fornitori creati" value={lastReport.suppliersCreated} className="text-green-700 dark:text-green-400" />
                  <StatTile label="Fornitori già presenti" value={lastReport.suppliersAlreadyPresent} className="text-blue-700 dark:text-blue-400" />
                  <StatTile label="Prodotti esaminati" value={lastReport.productsExamined} />
                  <StatTile label="Prodotti creati" value={lastReport.productsCreated} className="text-green-700 dark:text-green-400" />
                  <StatTile label="Prodotti già presenti" value={lastReport.productsAlreadyPresent} className="text-blue-700 dark:text-blue-400" />
                  <StatTile label="Fornitori demo ignorati" value={lastReport.suppliersSeedSkipped ?? 0} />
                  <StatTile label="Prodotti demo ignorati" value={lastReport.productsSeedSkipped ?? 0} />
                  <StatTile label="Conflitti" value={lastReport.conflicts.length} className="text-amber-700 dark:text-amber-400" />
                  <StatTile label="Errori" value={lastReport.errors.length} className="text-red-700 dark:text-red-400" />
                </div>

                {lastReport.conflicts.length > 0 && (
                  <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4 mb-4">
                    <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-2">Conflitti</h3>
                    <ul className="text-sm text-amber-700 dark:text-amber-200 space-y-1 list-disc list-inside">
                      {lastReport.conflicts.map((c: { entity: string; name: string; reason: string }, i: number) => (
                        <li key={i}>{c.entity === 'supplier' ? 'Fornitore' : 'Prodotto'} «{c.name}»: {c.reason}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {lastReport.errors.length > 0 && (
                  <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-4 mb-4">
                    <h3 className="text-sm font-semibold text-red-800 dark:text-red-300 mb-2">Errori</h3>
                    <ul className="text-sm text-red-700 dark:text-red-200 space-y-1 list-disc list-inside">
                      {lastReport.errors.map((e: { entity: string; name: string; message: string }, i: number) => (
                        <li key={i}>{e.entity === 'supplier' ? 'Fornitore' : 'Prodotto'} «{e.name}»: {e.message}</li>
                      ))}
                    </ul>
                  </div>
                )}

                <div className="flex gap-2">
                  <Button variant="secondary" onClick={handleClearReport} className="w-auto">
                    Cancella report
                  </Button>
                  {!running && lastReport && (
                    <Button variant="secondary" onClick={handleLoadReport} className="w-auto">
                      Ricarica report
                    </Button>
                  )}
                </div>
              </section>
            )}

            {!lastReport && !running && (
              <p className="text-sm text-gray-500 dark:text-gray-400">
                Nessun report disponibile. Esegui la migrazione per generarne uno.
              </p>
            )}

            <RecipeImportSection />
          </>
        ) : (
          <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-lg p-6">
            <h3 className="text-sm font-semibold text-red-800 dark:text-red-300">Accesso negato</h3>
            <p className="text-sm text-red-700 dark:text-red-400 mt-1">
              Solo gli amministratori possono eseguire la migrazione dei dati.
            </p>
          </div>
        )}

        {error && <p className="text-red-600 dark:text-red-400 mt-2 animate-fade-fast">{error}</p>}
        {success && <p className="text-green-600 dark:text-green-400 mt-2 animate-fade-fast">{success}</p>}
      </div>
    </AnimatedPage>
  );
};

/**
 * Import una tantum di ricette e preparazioni salvate in questo browser (PR-12c).
 * Idempotente: si può ripetere su ogni dispositivo senza creare duplicati.
 */
function RecipeImportSection() {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<RecipeImportReport | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const handleImport = async () => {
    setRunning(true);
    setImportError(null);
    setReport(null);
    try {
      setReport(await importLocalRecipes());
    } catch (err) {
      setImportError(describeApiError(err, "Errore durante l'import di ricette e preparazioni"));
    } finally {
      setRunning(false);
    }
  };

  return (
    <section className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6" data-testid="recipe-import">
      <h2 className="text-lg font-semibold text-gray-900 dark:text-white mb-3">Ricette ed etichette</h2>
      <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
        Copia nel backend le ricette e le preparazioni (etichette) salvate in questo browser. Gli
        ingredienti si abbinano ai prodotti del magazzino per nome esatto: conviene eseguire prima la
        migrazione dei prodotti qui sopra. Le etichette restano come sono state stampate. Operazione
        idempotente, da ripetere su ogni dispositivo che ha ricette locali; i dati locali non vengono
        modificati.
      </p>
      <Button variant="primary" onClick={handleImport} disabled={running} className="w-auto">
        {running ? 'Import in corso…' : 'Importa ricette ed etichette'}
      </Button>
      {importError && <p role="alert" className="text-red-600 dark:text-red-400 mt-3">{importError}</p>}
      {report && (
        <div className="mt-4 space-y-4" data-testid="recipe-import-report">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <StatTile label="Ricette locali" value={report.localRecipes} />
            <StatTile label="Ricette importate" value={report.recipesCreated} className="text-green-700 dark:text-green-400" />
            <StatTile label="Ricette già importate" value={report.recipesExisting} className="text-blue-700 dark:text-blue-400" />
            <StatTile label="Ingredienti non abbinati" value={report.ingredientsUnmatched.length} className="text-amber-700 dark:text-amber-400" />
            <StatTile label="Preparazioni locali" value={report.localPreparations} />
            <StatTile label="Preparazioni importate" value={report.preparationsCreated} className="text-green-700 dark:text-green-400" />
            <StatTile label="Preparazioni già importate" value={report.preparationsExisting} className="text-blue-700 dark:text-blue-400" />
            <StatTile label="Scartate" value={report.skipped.length + report.preparationsWithoutRecipe.length} className="text-red-700 dark:text-red-400" />
          </div>
          <ImportList title="Ingredienti non abbinati (riga non importata)"
            items={report.ingredientsUnmatched.map((u) => `${u.recipe}: «${u.productName}» – ${u.reason}`)} />
          <ImportList title="Ricette importate senza ingredienti: non si possono preparare finché non li aggiungi"
            items={report.recipesWithoutIngredients} />
          <ImportList title="Ricette rinominate (nome già usato)"
            items={report.recipesRenamed.map((r) => `«${r.from}» → «${r.to}»`)} />
          <ImportList title="Codici lotto rinominati (già presenti nel backend)"
            items={report.lotCodesRenamed.map((l) => `${l.from} → ${l.to}`)} />
          <ImportList title="Preparazioni senza ricetta locale"
            items={report.preparationsWithoutRecipe} />
          <ImportList title="Elementi locali scartati"
            items={report.skipped.map((x) => `${x.kind} ${x.name}: ${x.reason}`)} />
        </div>
      )}
    </section>
  );
}

function ImportList({ title, items }: { title: string; items: string[] }) {
  if (items.length === 0) return null;
  return (
    <div className="bg-amber-50 dark:bg-amber-900/20 border border-amber-200 dark:border-amber-800 rounded-lg p-4">
      <h3 className="text-sm font-semibold text-amber-800 dark:text-amber-300 mb-2">{title}</h3>
      <ul className="text-sm text-amber-700 dark:text-amber-200 space-y-1 list-disc list-inside">
        {items.map((text, i) => <li key={i}>{text}</li>)}
      </ul>
    </div>
  );
}

function StatTile({ label, value, className }: { label: string; value: number; className?: string }) {
  return (
    <div className={`bg-gray-50 dark:bg-brand-800/50 rounded-lg p-3 text-center ${className ?? ''}`}>
      <div className="text-2xl font-bold text-gray-900 dark:text-white">{value}</div>
      <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">{label}</div>
    </div>
  );
};

export default MigrationPage;
