import React, { useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { RecipePreparation } from '../domain/recipeTypes';
import { formatDecimal } from '../util/decimal';
import {
  PreparationView,
  describeApiError,
  getPreparationBackend,
  listPreparationsBackend,
} from '../repositories/recipeBackendRepository';
import { LabelPreviewModal } from '../components/ui/LabelPreviewModal';
import { AnimatedPage } from '../components/ui/PageHeader';
import { printIfCurrent } from '../util/appUpdate';

/**
 * Labels page – archive and reprint preparation labels.
 */
const Labels: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  // Preparazione di ?prep= già aperta e già stampata automaticamente (D39): una volta sola.
  const autoOpenedFor = useRef<string | null>(null);
  const autoPrintedFor = useRef<string | null>(null);

  const formatDate = (date?: string | null): string => {
    if (!date) return 'N/A';
    return new Date(date).toLocaleDateString('it-IT');
  };

  const searchParams = new URLSearchParams(location.search);
  const prepId = searchParams.get('prep');

  const [preparations, setPreparations] = useState<PreparationView[]>([]);
  const [selectedPreparation, setSelectedPreparation] = useState<RecipePreparation | null>(null);
  const [showPreview, setShowPreview] = useState(false);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Archivio delle preparazioni dal backend (PR-12b), dalla più recente.
  const load = async () => {
    setLoading(true);
    setError(null);
    try {
      setPreparations(await listPreparationsBackend());
    } catch (err) {
      setError(describeApiError(err, 'Impossibile caricare le etichette'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    load();
  }, []);

  // Auto-open preview if prep ID is passed in URL - load the specific prep if needed
  useEffect(() => {
    if (prepId && !selectedPreparation && !loading && autoOpenedFor.current !== prepId) {
      autoOpenedFor.current = prepId;
      // First check if already in loaded preparations
      const existing = preparations.find(p => String(p.id) === prepId);
      if (existing) {
        setSelectedPreparation(existing.label);
        setShowPreview(true);
      } else if (/^\d+$/.test(prepId)) {
        // Not in the list (e.g. list failed): load it directly
        getPreparationBackend(Number(prepId))
          .then(prep => {
            setSelectedPreparation(prep.label);
            setShowPreview(true);
          })
          .catch(err => setError(describeApiError(err, 'Impossibile caricare l\'etichetta')));
      }
    }
  }, [prepId, preparations, selectedPreparation, loading]);

  // Auto-trigger print when preview opens via URL param (direct from recipe).
  // Con una versione nuova dell'app in attesa non parte (D62): dopo "Aggiorna ora" la pagina si
  // ricarica con lo stesso ?prep= e stampa la versione nuova.
  useEffect(() => {
    if (showPreview && prepId && autoPrintedFor.current !== prepId) {
      let open = true;
      const timer = setTimeout(() => {
        autoPrintedFor.current = prepId;
        printIfCurrent(() => open);
      }, 500);
      return () => {
        open = false;
        clearTimeout(timer);
      };
    }
  }, [showPreview, prepId]);

  const filteredPreparations = preparations.filter(p =>
    p.label.foodNameSnapshot.toLowerCase().includes(search.toLowerCase()) ||
    p.lotCode.toLowerCase().includes(search.toLowerCase())
  );

  const handlePreparationSelect = (prep: RecipePreparation) => {
    setSelectedPreparation(prep);
    setShowPreview(true);
  };

  const closePreview = () => {
    setShowPreview(false);
    setSelectedPreparation(null);
    // Senza togliere ?prep= l'effetto sopra riapriva la modale e rilanciava la stampa (D39).
    // replace: "indietro" non riporta alla modale.
    if (prepId) navigate('/labels', { replace: true });
  };

  return (
    <AnimatedPage>
      <div className="space-y-6">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Archivio etichette</h1>
        <p className="text-gray-600 dark:text-gray-400 -mt-4">Cerca e ri-stampa etichette di preparazioni già create</p>

        {/* Search bar */}
        <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-6">
          <label className="block font-medium mb-2 text-gray-900 dark:text-white">Cerca preparazione</label>
          <input
            type="text"
            placeholder="Nome prodotto o numero lotto..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="w-full max-w-md px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
          />
        </div>

        {/* Preparations list */}
        {loading ? (
          <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
        ) : error ? (
          <div role="alert" data-testid="labels-error" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            <p>{error}</p>
            <button type="button" onClick={load} className="mt-2 underline">Riprova</button>
          </div>
        ) : filteredPreparations.length === 0 ? (
          <div className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-8 text-center">
            <p className="text-gray-600 dark:text-gray-400 text-lg">
              {search ? '🔍 Nessuna preparazione trovata.' : '📦 Nessuna preparazione presente.'}
            </p>
            {!search && (
              <p className="text-sm text-gray-500 dark:text-gray-500 mt-2">Vai su una ricetta per crearne una nuova.</p>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredPreparations.map(({ id, label: prep, voidedAt }) => (
              <div
                key={id}
                onClick={() => handlePreparationSelect(prep)}
                className="border border-gray-200 dark:border-brand-600 rounded-xl p-4 hover:shadow-md cursor-pointer bg-white dark:bg-brand-800 transition-shadow"
              >
                <div className="flex flex-col gap-1">
                  <div className="font-semibold text-gray-900 dark:text-white text-lg">
                    {prep.foodNameSnapshot}
                  </div>
                  <div className="font-mono font-bold text-primary-700 dark:text-primary-300">
                    Lotto {prep.lotCode}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-400">
                    {formatDecimal(prep.producedQuantity)} {prep.producedUnit} • {formatDate(prep.producedAt)}
                  </div>
                  {voidedAt && <div className="text-sm font-semibold text-red-600 dark:text-red-400">Annullata</div>}
                </div>
              </div>
            ))}
          </div>
        )}

        {/* Shared Label Preview Modal */}
        <LabelPreviewModal
          isOpen={showPreview}
          onClose={closePreview}
          preparation={selectedPreparation}
        />
      </div>
    </AnimatedPage>
  );
};

export default Labels;