import React, { useEffect, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { formatDecimal } from '../util/decimal';
import { voidedText } from '../util/voidedText';
import { useLabelPreview } from '../hooks/useLabelPreview';
import { useCapabilities } from '../auth/AuthContext';
import {
  PreparationView,
  describeApiError,
  getPreparationBackend,
  listPreparationsBackend,
  voidPreparationBackend,
} from '../repositories/recipeBackendRepository';
import { LabelPreviewModal } from '../components/ui/LabelPreviewModal';
import { AnimatedPage } from '../components/ui/PageHeader';
import { Button } from '../components/ui/Button';
import { VoidDialog } from '../components/VoidDialog';
import { TraceLink } from '../components/TraceLink';
import { printIfCurrent } from '../util/appUpdate';
import { lotSearchLink, plainNumber } from '../util/lotNumber';

/** Lotti degli ingredienti con il numero cercato, quello di oggi o quello di quando è stato indicato (D69). */
function lotsWithNumber(view: PreparationView, number: string): string[] {
  if (!number) return [];
  return (view.ingredientLots ?? [])
    .filter((lot) => [lot.number, lot.recordedNumber].some((n) => plainNumber(n).includes(number)))
    .map((lot) => {
      const ingredient = view.label.ingredientSnapshot.find((i) => i.itemId === String(lot.productId));
      return `Contiene il lotto ${lot.number}${lot.recordedNumber === lot.number ? '' : ` (registrato come ${lot.recordedNumber})`} di ${ingredient?.itemName}`;
    });
}

/**
 * Labels page – archive and reprint preparation labels. An admin can void a preparation (D67).
 * The search also finds the lots of the ingredients, and sends to Traceability for a recall (D69).
 */
const Labels: React.FC = () => {
  const location = useLocation();
  const navigate = useNavigate();
  const { canDelete } = useCapabilities();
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
  const [voiding, setVoiding] = useState<PreparationView | null>(null);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  /** Preparazione riletta o annullata: cambia la scheda dov'è. Un annullamento non si disfa: una lettura partita prima non lo toglie. */
  const replacePreparation = (fresh: PreparationView) =>
    setPreparations((prev) => prev.map((p) => (p.id === fresh.id && !p.voidedAt ? fresh : p)));
  const preview = useLabelPreview(replacePreparation);
  const { preparation: selectedPreparation, check } = preview;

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
        preview.open(existing);
      } else if (/^\d+$/.test(prepId)) {
        // Not in the list (e.g. list failed): load it directly
        getPreparationBackend(Number(prepId))
          .then(preview.open)
          .catch(err => setError(describeApiError(err, 'Impossibile caricare l\'etichetta')));
      }
    }
  }, [prepId, preparations, selectedPreparation, loading]);

  // Auto-trigger print when preview opens via URL param (direct from recipe).
  // Con una versione nuova dell'app in attesa non parte (D62): dopo "Aggiorna ora" la pagina si
  // ricarica con lo stesso ?prep= e stampa la versione nuova. Aspetta la rilettura dal server: una
  // preparazione annullata non si stampa (D67) e senza risposta decide il tocco, non la stampa automatica.
  useEffect(() => {
    if (check.error && prepId) autoPrintedFor.current = prepId;
    if (selectedPreparation && !check.reading && prepId && !selectedPreparation.voidedAt && autoPrintedFor.current !== prepId) {
      let open = true;
      const timer = setTimeout(() => {
        if (autoPrintedFor.current === prepId) return; // intanto ha già stampato il tocco
        autoPrintedFor.current = prepId;
        printIfCurrent(() => open);
      }, 500);
      return () => {
        open = false;
        clearTimeout(timer);
      };
    }
  }, [prepId, selectedPreparation, check.reading, check.error]);

  const term = search.trim();
  const number = plainNumber(term);
  const filteredPreparations = preparations
    .map((view) => ({ view, lots: lotsWithNumber(view, number) }))
    .filter(({ view, lots }) =>
      view.label.foodNameSnapshot.toLowerCase().includes(term.toLowerCase()) ||
      (number !== '' && plainNumber(view.lotCode).includes(number)) ||
      lots.length > 0
    );
  // Qui c'è solo chi indica il lotto: chi potrebbe averlo usato è in Tracciabilità.
  const traceUrl = lotSearchLink(term);
  const traceLink = traceUrl && (
    <Link
      to={traceUrl}
      className="inline-flex min-h-[44px] items-center text-sm font-medium text-primary-600 hover:underline dark:text-primary-400"
    >
      Cerca questo numero in Tracciabilità
    </Link>
  );

  const handleVoid = async (reason: string) => {
    if (!voiding) return;
    replacePreparation(await voidPreparationBackend(voiding.id, reason));
    setVoiding(null);
  };

  const closePreview = () => {
    preview.close();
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

        {traceLink && filteredPreparations.some(({ lots }) => lots.length > 0) && (
          <div data-testid="labels-trace" className="text-sm text-gray-600 dark:text-gray-400">
            <p>Qui trovi solo le etichette che indicano quel lotto. Per un richiamo controlla anche quelle che potrebbero averlo usato.</p>
            {traceLink}
          </div>
        )}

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
            {traceLink}
          </div>
        ) : (
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredPreparations.map(({ view, lots }) => {
              const prep = view.label;
              return (
              <div
                key={view.id}
                data-testid="preparation-card"
                onClick={() => preview.open(view)}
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
                  {lots.map((text) => (
                    <div key={text} data-testid="card-lot" className="text-sm font-medium text-gray-900 dark:text-white [overflow-wrap:anywhere]">{text}</div>
                  ))}
                  {view.voidedAt && (
                    <div className="break-words text-sm text-red-600 dark:text-red-400">
                      <span className="font-semibold">Annullata</span>{' '}
                      {voidedText(view.voidedByName, view.voidedAt, view.voidReason)}
                    </div>
                  )}
                </div>
                <div><TraceLink preparation={view.id} number={prep.lotCode} /></div>
                {canDelete && !view.voidedAt && (
                  <Button
                    variant="ghost"
                    onClick={(e) => {
                      e.stopPropagation();
                      setVoiding(view);
                    }}
                    className="mt-1 -ml-4 h-11 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-900/20"
                  >
                    Annulla preparazione
                  </Button>
                )}
              </div>
              );
            })}
          </div>
        )}

        {/* Shared Label Preview Modal */}
        <LabelPreviewModal
          {...preview.modal}
          onClose={closePreview}
          onPrint={() => {
            if (prepId) autoPrintedFor.current = prepId;
          }}
        />

        {voiding && (
          <VoidDialog
            what="preparazione"
            summary={[
              ['Prodotto', voiding.label.foodNameSnapshot],
              ['Lotto', voiding.lotCode],
              ['Quantità', `${formatDecimal(voiding.label.producedQuantity)} ${voiding.label.producedUnit}`],
              ['Prodotta il', formatDate(voiding.label.producedAt)],
            ]}
            onConfirm={handleVoid}
            onClose={(failed) => {
              setVoiding(null);
              if (failed) load();
            }}
          />
        )}
      </div>
    </AnimatedPage>
  );
};

export default Labels;