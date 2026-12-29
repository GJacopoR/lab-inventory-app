import React, { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useParams, useNavigate } from 'react-router-dom';
import { useRecipes, usePreparations } from '../hooks/useRecipes';
import { useLabelPreview } from '../hooks/useLabelPreview';
import { Button } from '../components/ui/Button';
import { LabelPreviewModal } from '../components/ui/LabelPreviewModal';
import { Modal } from '../components/ui/Modal';
import { NumberStepper } from '../components/ui/NumberStepper';
import { AnimatedPage } from '../components/ui/PageHeader';
import { formatDecimal } from '../util/decimal';
import { voidedText } from '../util/voidedText';
import { useCapabilities } from '../auth/AuthContext';
import { RecipeActions } from '../components/RecipeActions';
import { ProductLabelModal } from '../components/ProductLabelModal';
import { IngredientLots } from '../components/IngredientLots';
import { TraceLink } from '../components/TraceLink';
import { describeApiError, unverifiedProductsOf } from '../repositories/recipeBackendRepository';
import { LotOption, refusedLotsOf } from '../repositories/traceabilityRepository';
import { allergenNames } from '../domain/allergens';
import { formatDay, labelExpiry, localToday, oldestProductionDay, productionDateError } from '../util/labelDates';
import { expiredOn } from '../util/lotExpiry';

/** Detailed view of a single recipe with availability and production */
const RecipeDetail: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { loadDetail, detail, detailError } = useRecipes();
  const { preparations, loadPreparations, createPreparation, replacePreparation, error: preparationsError } = usePreparations();
  const [labelProductId, setLabelProductId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showPrepModal, setShowPrepModal] = useState(false);
  /** Prodotti da verificare indicati dal server quando ha rifiutato la preparazione (D49). */
  const [refusedFor, setRefusedFor] = useState<{ id: number; name: string }[]>([]);
  const [prepQuantity, setPrepQuantity] = useState(0);
  /** Invio rifiutato per la quantità: il messaggio sparisce quando la quantità è valida. */
  const [quantityRefused, setQuantityRefused] = useState(false);
  const [shelfLife, setShelfLife] = useState<'3_days' | '7_days' | '2_years'>('7_days');
  const [dateType, setDateType] = useState<'best_before' | 'use_by'>('best_before');
  const [storageCond, setStorageCond] = useState<'refrigerated' | 'dry_place'>('refrigerated');
  /** Data di produzione AAAA-MM-GG, sempre visibile e inviata al server (D43). */
  const [producedAt, setProducedAt] = useState(localToday);
  /** Data diversa da oggi in un modulo chiuso dal rifiuto per gli allergeni: riaprendolo resta. */
  const keepDate = useRef(false);
  /** Lotti scelti (D69): si svuotano chiudendo il modulo, non quando lo chiude il rifiuto per gli allergeni. */
  const [chosenLots, setChosenLots] = useState<LotOption[]>([]);
  const [refusedLots, setRefusedLots] = useState<number[]>([]);
  const [lotsVersion, setLotsVersion] = useState(0);
  /**
   * Al posto del modulo: 'lots' = domanda prima di preparare con lotti mancanti o scaduti, un avviso, mai un
   * blocco; 'close' = domanda prima di chiudere con dei lotti scelti; 'ignored' = etichetta creata da un
   * server tornato alla versione precedente, che non conosce i lotti e li ha ignorati.
   */
  const [asking, setAsking] = useState<'lots' | 'close' | 'ignored' | null>(null);
  const createdId = useRef(0);
  const quantityRef = useRef<HTMLDivElement>(null);
  const lotsRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLParagraphElement>(null);
  const labelPreview = useLabelPreview(replacePreparation);

  const { canCreate, canEdit } = useCapabilities();

  // Quantità proposta = resa, una volta per ricetta: un campo svuotato non si riempie da solo (D50). Si
  // ripropone se la ricetta è riletta con un'altra resa o unità, cambiata qui o da altri (D53).
  useEffect(() => {
    if (detail) setPrepQuantity(detail.expectedYield);
  }, [detail?.id, detail?.expectedYield, detail?.yieldUnit]);
  // Solo riaprendo la finestra: se il campo era rimasto vuoto si ripropone la resa e l'avviso riparte.
  useEffect(() => {
    if (!showPrepModal) return;
    setQuantityRefused(false);
    if (detail && !(prepQuantity > 0)) setPrepQuantity(detail.expectedYield);
  }, [showPrepModal]);

  useEffect(() => {
    if (id) {
      loadDetail(Number(id));
      loadPreparations(Number(id));
    }
    setChosenLots([]);
  }, [id, loadDetail, loadPreparations]);

  // A ogni apertura del modulo la data riparte da oggi: la pagina può restare aperta per giorni (D43).
  useEffect(() => {
    if (!showPrepModal) return;
    if (!keepDate.current) setProducedAt(localToday());
    keepDate.current = false;
    setError(null);
    setRefusedLots([]);
  }, [showPrepModal]);

  // L'errore dell'ultimo invio non vale più dopo una modifica di data o durata.
  useEffect(() => {
    setError(null);
  }, [producedAt, shelfLife]);

  const today = localToday();
  const dateError = productionDateError(producedAt, today);
  const expiresOn = dateError ? null : labelExpiry(producedAt, shelfLife);
  const alreadyExpired = expiresOn !== null && expiresOn < today;

  // La ricetta può essere stata riletta con altri ingredienti: contano solo i lotti di quelli di adesso.
  const usedLots = chosenLots.filter((l) => detail?.ingredients.some((i) => i.productId === l.productId));
  const withoutLot = detail?.ingredients.filter((i) => !usedLots.some((l) => l.productId === i.productId)) ?? [];
  const expiredLots = usedLots.filter((l) => expiredOn(l, producedAt));

  const closePrepModal = () => {
    setShowPrepModal(false);
    setAsking(null);
    setChosenLots([]);
  };

  const backToLots = () => {
    flushSync(() => setAsking(null));
    lotsRef.current?.scrollIntoView?.({ block: 'start' });
  };

  const lotNames = (lots: LotOption[]) =>
    lots.map((l) => `${l.number} (${detail?.ingredients.find((i) => i.productId === l.productId)?.productName})`).join(', ');

  /** Navigate to Labels page with preparation ID for preview */
  const showLabel = () => navigate(`/labels?prep=${createdId.current}`);

  /** Esc, ✕, tocco fuori e «Annulla». Durante l'invio la finestra resta: l'esito deve vedersi. */
  const requestClose = () => {
    if (submitting) return;
    if (asking === 'ignored') showLabel();
    else if (asking) backToLots();
    else if (usedLots.length > 0) setAsking('close');
    else closePrepModal();
  };

  const handleSubmitPreparation = (e: React.FormEvent) => {
    e.preventDefault();
    if (dateError || alreadyExpired) {
      setError(dateError ?? "L'etichetta sarebbe già scaduta: controlla la data di produzione e la durata.");
      return;
    }
    setError(null);
    setQuantityRefused(!(prepQuantity > 0));
    if (!(prepQuantity > 0)) {
      // Il campo è in cima e il pulsante in fondo: il messaggio da solo resterebbe fuori dallo schermo.
      quantityRef.current?.scrollIntoView?.({ block: 'center' });
      quantityRef.current?.querySelector('input')?.focus({ preventScroll: true });
      return;
    }
    if (withoutLot.length > 0 || expiredLots.length > 0) setAsking('lots');
    else handleCreatePreparation();
  };

  // Navigate directly to label preview after creation
  const handleCreatePreparation = async () => {
    if (!detail) return;
    setSubmitting(true);
    try {
      // Scadenza, codice lotto, operatore, stabilimento e snapshot li calcola il server.
      const prep = await createPreparation(detail.id, {
        producedQuantity: prepQuantity,
        producedUnit: detail.yieldUnit,
        shelfLifePreset: shelfLife,
        dateType: dateType,
        storageCondition: storageCond,
        producedAt,
        ingredientLots: usedLots,
      });
      createdId.current = prep.id;
      if (usedLots.length > 0 && prep.ingredientLots === null) setAsking('ignored');
      else showLabel();
    } catch (err: any) {
      const products = unverifiedProductsOf(err);
      if (products) {
        // La pagina era aperta da prima di una modifica: si torna al dettaglio con i collegamenti.
        setRefusedFor(products);
        keepDate.current = producedAt !== today;
        setShowPrepModal(false);
        setAsking(null);
        loadDetail(detail.id);
      } else {
        const lots = refusedLotsOf(err);
        // Il modulo torna com'era: il messaggio è in fondo, accanto ai pulsanti e ai lotti.
        flushSync(() => {
          setAsking(null);
          setError(describeApiError(err, 'Errore nella creazione della preparazione'));
          setRefusedLots(lots ?? []);
          if (lots) setLotsVersion((n) => n + 1);
        });
        errorRef.current?.scrollIntoView?.({ block: 'center' });
        // Forse un altro dispositivo ha cambiato gli ingredienti.
        if (err?.response?.data?.detail?.code === 'lot_not_of_ingredient') loadDetail(detail.id);
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Back button handler: try navigate(-1), fall back to recipes list
  const handleBack = () => {
    if (window.history.length > 1) {
      navigate(-1);
    } else {
      navigate('/recipes');
    }
  };

  if (detailError) {
    return (
      <AnimatedPage>
        <div className="space-y-4 p-4">
          <div role="alert" data-testid="recipe-error" className="rounded-xl border border-red-200 bg-red-50 p-4 text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-300">
            {detailError}
          </div>
          <Button type="button" variant="secondary" onClick={() => navigate('/recipes')}>Torna alle ricette</Button>
        </div>
      </AnimatedPage>
    );
  }

  if (!detail) {
    return (
      <AnimatedPage>
        <div className="space-y-6 p-4">
          <p className="text-gray-600 dark:text-gray-400">Caricamento…</p>
        </div>
      </AnimatedPage>
    );
  }

  const recipe = detail;
  const { ingredients } = detail;
  const pending = ingredients.filter((i) => !i.allergensVerified).map((i) => ({ id: i.productId, name: i.productName }));
  const toVerify = pending.length > 0 ? pending : refusedFor;
  const allergensText = (ing: (typeof ingredients)[number]) =>
    ing.allergensVerified ? (
      <>
        {allergenNames(ing.allergens) || 'Nessun allergene'}
        {ing.mayContain.length > 0 && ` (può contenere: ${allergenNames(ing.mayContain)})`}
      </>
    ) : (
      <span className="font-semibold text-amber-700 dark:text-amber-300">Da verificare</span>
    );
  // Giacenza del prodotto (solo informativa): confrontabile solo se l'unità coincide.
  const availabilityText = (ing: (typeof ingredients)[number]) =>
    ing.availableQuantity === null ? '—' : `${ing.availableQuantity} ${ing.productUnit ?? ''}`.trim();
  const sufficiency = (ing: (typeof ingredients)[number]) =>
    ing.availableQuantity === null || ing.productUnit !== ing.unit
      ? null
      : ing.availableQuantity >= ing.quantity;

  return (
    <AnimatedPage>
      <div className="space-y-6 p-4">
        <div className="flex items-center gap-3">
          <button
            onClick={handleBack}
            className="p-2 rounded-lg hover:bg-gray-100 dark:hover:bg-brand-700 text-gray-700 dark:text-gray-300 transition-colors"
            aria-label="Torna indietro"
            title="Torna indietro"
          >
            ←
          </button>
          <h1 className="text-3xl font-bold text-primary-800 dark:text-primary-300">{recipe.name}</h1>
        </div>
        <RecipeActions
          recipe={recipe}
          onChanged={() => {
            setRefusedFor([]); // i prodotti rifiutati prima possono non essere più nella ricetta
            loadDetail(recipe.id);
          }}
        />
        {recipe.description && <p className="text-gray-600 dark:text-gray-300">{recipe.description}</p>}
        <section>
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Ingredienti</h2>
          {/* Mobile card view */}
          <div className="block md:hidden space-y-3 mt-2">
            {ingredients.map((ing) => {
              const ok = sufficiency(ing);
              return (
                <div key={ing.id} className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4">
                  <div className="font-medium text-gray-900 dark:text-white">{ing.productName}</div>
                  <div className="text-sm text-gray-600 dark:text-gray-300 mt-1">
                    Quantità richiesta: {ing.quantity} {ing.unit}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-300">
                    Disponibilità: {availabilityText(ing)}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-300">
                    {ok === null ? 'Unità diversa: confronto non disponibile' : ok ? 'Sufficiente ✓' : 'Insufficiente ✗'}
                  </div>
                  <div className="text-sm text-gray-600 dark:text-gray-300">Allergeni: {allergensText(ing)}</div>
                  {canEdit && (
                    <Button type="button" variant="secondary" className="mt-2 text-xs py-1 px-2" onClick={() => setLabelProductId(ing.productId)}>
                      Allergeni
                    </Button>
                  )}
                </div>
              );
            })}
          </div>
          {/* Desktop table view */}
          <table className="hidden md:table min-w-full table-auto border mt-2">
            <thead>
              <tr className="bg-gray-100 dark:bg-brand-700">
                <th className="p-2 text-left text-gray-900 dark:text-white">Prodotto</th>
                <th className="p-2 text-right text-gray-900 dark:text-white">Quantità richiesta</th>
                <th className="p-2 text-left text-gray-900 dark:text-white">Unità</th>
                <th className="p-2 text-left text-gray-900 dark:text-white">Disponibilità</th>
                <th className="p-2 text-left text-gray-900 dark:text-white">Sufficiente</th>
                <th className="p-2 text-left text-gray-900 dark:text-white">Allergeni</th>
                {canEdit && <th className="p-2 text-left text-gray-900 dark:text-white">Etichetta</th>}
              </tr>
            </thead>
            <tbody>
              {ingredients.map((ing) => {
                const ok = sufficiency(ing);
                return (
                  <tr key={ing.id} className="border-t border-gray-200 dark:border-brand-700">
                    <td className="p-2 text-gray-900 dark:text-white">{ing.productName}</td>
                    <td className="p-2 text-right text-gray-600 dark:text-gray-300">{ing.quantity}</td>
                    <td className="p-2 text-gray-600 dark:text-gray-300">{ing.unit}</td>
                    <td className="p-2 text-gray-600 dark:text-gray-300">{availabilityText(ing)}</td>
                    <td className="p-2 text-gray-600 dark:text-gray-300" title={ok === null ? 'Unità diversa: confronto non disponibile' : undefined}>
                      {ok === null ? '—' : ok ? '✓' : '✗'}
                    </td>
                    <td className="p-2 text-gray-600 dark:text-gray-300">{allergensText(ing)}</td>
                    {canEdit && (
                      <td className="p-2">
                        <Button type="button" variant="secondary" className="text-xs py-1 px-2" onClick={() => setLabelProductId(ing.productId)}>
                          Allergeni
                        </Button>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </section>

        {canCreate && !recipe.archivedAt && (
        <section className="mt-6">
          <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Preparazione</h2>
          <p className="text-gray-600 dark:text-gray-300 text-sm mb-3">
            Crea una nuova preparazione da questa ricetta e genera l'etichetta.
          </p>
          {toVerify.length > 0 && (
            <div role="alert" data-testid="allergens-to-verify" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
              <p className="font-medium">
                {refusedFor.length > 0 && 'Preparazione non creata. '}
                Prima di preparare l'etichetta conferma gli allergeni di:
              </p>
              <ul className="mt-2 flex flex-wrap gap-2">
                {toVerify.map((p) => (
                  <li key={p.id}>
                    <Button type="button" variant="secondary" className="text-sm" onClick={() => setLabelProductId(p.id)} disabled={!canEdit}>
                      Verifica {p.name}
                    </Button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {ingredients.length === 0 && (
            <p id="recipe-without-ingredients" data-testid="recipe-without-ingredients" className="mb-3 rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 dark:border-amber-700 dark:bg-amber-900/20 dark:text-amber-200">
              Questa ricetta non ha ingredienti: l'etichetta uscirebbe senza elenco e senza allergeni. Aggiungi gli
              ingredienti alla ricetta, o creane una nuova, prima di prepararla.
            </p>
          )}
          <Button
            variant="primary"
            className="px-6 py-3 text-base"
            onClick={() => setShowPrepModal(true)}
            disabled={toVerify.length > 0 || ingredients.length === 0}
            aria-describedby={ingredients.length === 0 ? 'recipe-without-ingredients' : undefined}
          >
            Prepara e stampa etichetta
          </Button>
          {error && <p className="text-red-600 dark:text-red-400 mt-2">{error}</p>}
        </section>
        )}

        {preparationsError && (
          <p role="alert" className="text-red-600 dark:text-red-400 mt-4">{preparationsError}</p>
        )}

        {/* Preparations history */}
        {preparations.length > 0 && (
          <section className="mt-6">
            <h2 className="text-xl font-semibold text-gray-900 dark:text-white">Preparazioni effettuate</h2>
            <p className="text-gray-600 dark:text-gray-400 text-sm mb-3">Clicca su una preparazione per vedere o stampare l'etichetta</p>
            <div className="mt-3 space-y-2">
              {preparations.map((view) => {
                const prep = view.label;
                return (
                <div key={view.id} onClick={() => labelPreview.open(view)} className="bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 p-4 hover:shadow-md transition-shadow cursor-pointer">
                  <div className="flex items-center justify-between">
                    <div>
                      <h3 className="font-semibold text-gray-900 dark:text-white text-lg">{prep.foodNameSnapshot}</h3>
                      <div className="text-sm text-primary-700 dark:text-primary-300 font-mono mt-1">Lotto {prep.lotCode}</div>
                    </div>
                    <div className="text-right">
                      <div className="text-gray-700 dark:text-gray-300">{formatDecimal(prep.producedQuantity)} {prep.producedUnit}</div>
                      <div className="text-xs text-gray-500 dark:text-gray-400 mt-1">{new Date(prep.producedAt).toLocaleDateString('it-IT')}</div>
                    </div>
                  </div>
                  {view.voidedAt && (
                    <p className="mt-2 break-words text-sm text-red-600 dark:text-red-400">
                      <span className="font-semibold">Annullata</span>{' '}
                      {voidedText(view.voidedByName, view.voidedAt, view.voidReason)}
                    </p>
                  )}
                  <TraceLink preparation={view.id} number={prep.lotCode} />
                </div>
                );
              })}
            </div>
          </section>
        )}

        {/* Create Preparation Modal */}
        <Modal isOpen={showPrepModal} onClose={requestClose} title="Prepara etichetta" size="md" view={asking}>
          {asking === 'ignored' && (
            <div role="alert" data-testid="lots-ignored" className="space-y-4 text-gray-900 dark:text-white [overflow-wrap:anywhere]">
              <p>
                Etichetta creata, ma i lotti non sono stati registrati: il server usa una versione precedente dell&apos;app.
                Segnali a parte: {lotNames(usedLots)}. Dopo il prossimo aggiornamento si potranno indicare da «Lotti usati».
              </p>
              <Button type="button" variant="primary" className="min-h-[44px]" autoFocus onClick={showLabel}>
                Vai all&apos;etichetta
              </Button>
            </div>
          )}
          {asking === 'close' && (
            <div role="alertdialog" aria-label="Lotti scelti" data-testid="lots-unsaved" className="space-y-4">
              <p className="text-gray-900 dark:text-white">Hai scelto dei lotti. Se chiudi adesso vanno persi.</p>
              <div className="flex flex-col gap-2 sm:flex-row-reverse">
                <Button type="button" variant="primary" className="min-h-[44px]" autoFocus onClick={backToLots}>
                  Torna ai lotti
                </Button>
                <Button type="button" variant="secondary" className="min-h-[44px]" onClick={closePrepModal}>
                  Chiudi senza preparare
                </Button>
              </div>
            </div>
          )}
          {asking === 'lots' && (
            <div role="alertdialog" aria-label="Lotti da controllare" data-testid="lots-confirm" className="space-y-4">
              <div className="space-y-2 text-gray-900 dark:text-white [overflow-wrap:anywhere]">
                {withoutLot.length > 0 && <p>Senza lotto: {withoutLot.map((i) => i.productName).join(', ')}</p>}
                {expiredLots.length > 0 && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Scaduti: {lotNames(expiredLots)}
                  </p>
                )}
              </div>
              <p className="text-sm text-gray-600 dark:text-gray-400">
                Puoi preparare lo stesso: i lotti si possono indicare o correggere anche dopo, da «Lotti usati».
              </p>
              <div className="flex flex-col gap-2 sm:flex-row-reverse">
                <Button type="button" variant="primary" className="min-h-[44px]" autoFocus onClick={backToLots} disabled={submitting}>
                  Torna ai lotti
                </Button>
                <Button type="button" variant="secondary" className="min-h-[44px]" onClick={handleCreatePreparation} disabled={submitting}>
                  {submitting ? 'Creazione…' : 'Prepara lo stesso'}
                </Button>
              </div>
            </div>
          )}
          {/* Durante la domanda il modulo resta montato, solo nascosto: quanto scritto non si perde. */}
          <form onSubmit={handleSubmitPreparation} hidden={asking !== null} className="space-y-4">
            <p className="text-sm text-gray-600 dark:text-gray-400 mb-3">
              Stai preparando: <strong className="text-gray-900 dark:text-white">{recipe.name}</strong>
            </p>

            {/* Essential Inputs */}
            <div className="space-y-3">
              <div ref={quantityRef}>
                <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Quantità preparata</label>
                <NumberStepper label="Quantità preparata" value={prepQuantity} onChange={setPrepQuantity} unit={recipe.yieldUnit} />
                {quantityRefused && !(prepQuantity > 0) && (
                  <p role="alert" data-testid="prep-quantity-error" className="mt-1 text-sm text-red-600 dark:text-red-400">
                    La quantità preparata deve essere maggiore di 0.
                  </p>
                )}
              </div>

              <div>
                <label htmlFor="prep-produced-at" className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Data di produzione</label>
                <input
                  id="prep-produced-at"
                  type="date"
                  value={producedAt}
                  min={oldestProductionDay(today)}
                  max={today}
                  onChange={(e) => setProducedAt(e.target.value)}
                  aria-invalid={dateError !== null}
                  aria-describedby={dateError ? 'prep-produced-at-error' : undefined}
                  className="block w-full min-w-0 min-h-[44px] appearance-none px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white dark:[color-scheme:dark] focus:ring-2 focus:ring-primary-500"
                />
                {dateError && <p id="prep-produced-at-error" className="text-red-600 dark:text-red-400 text-sm mt-1">{dateError}</p>}
              </div>

              <div>
                <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Tipo scadenza</label>
                <select
                  value={dateType}
                  onChange={(e) => setDateType(e.target.value as 'best_before' | 'use_by')}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                >
                  <option value="best_before">Da consumarsi preferibilmente entro (TMC)</option>
                  <option value="use_by">Da consumarsi entro (scadenza)</option>
                </select>
              </div>

              <div>
                <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Durata</label>
                <select
                  value={shelfLife}
                  onChange={(e) => setShelfLife(e.target.value as '3_days' | '7_days' | '2_years')}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                >
                  <option value="3_days">3 giorni</option>
                  <option value="7_days">7 giorni</option>
                  <option value="2_years">2 anni</option>
                </select>
                {expiresOn && (
                  <p data-testid="prep-expiry" className={`text-sm mt-1 ${alreadyExpired ? 'text-red-600 dark:text-red-400' : 'text-gray-700 dark:text-gray-300'}`}>
                    Scadenza: <strong>{formatDay(expiresOn)}</strong>
                    {alreadyExpired && ' (già passata)'}
                  </p>
                )}
              </div>

              <div>
                <label className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">Conservazione</label>
                <select
                  value={storageCond}
                  onChange={(e) => setStorageCond(e.target.value as 'refrigerated' | 'dry_place')}
                  className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                >
                  <option value="refrigerated">Refrigerato</option>
                  <option value="dry_place">Luogo fresco e asciutto</option>
                </select>
                <p className="text-xs text-gray-500 dark:text-gray-400 mt-1">Stabilimento, scadenza e codice lotto sono impostati dal server. L'operatore (utente collegato) resta registrato nella preparazione e non viene stampato.</p>
              </div>
            </div>

            <div ref={lotsRef}>
              <IngredientLots
                key={recipe.id}
                mode="prepare"
                recipeId={recipe.id}
                ingredients={ingredients.map((i) => ({ productId: i.productId, name: i.productName }))}
                day={producedAt}
                chosen={chosenLots}
                onChange={(lots) => {
                  setChosenLots(lots);
                  setError(null);
                }}
                refused={refusedLots}
                version={lotsVersion}
                disabled={submitting}
              />
            </div>

            {error && <p ref={errorRef} role="alert" className="text-red-600 dark:text-red-400 text-sm [overflow-wrap:anywhere]">{error}</p>}

            <div className="flex justify-end gap-2 pt-4">
              <Button type="button" variant="secondary" onClick={requestClose} disabled={submitting}>
                Annulla
              </Button>
              <Button type="submit" variant="primary" disabled={submitting}>
                {submitting ? 'Creazione…' : 'Prepara etichetta'}
              </Button>
            </div>
          </form>
        </Modal>

        {labelProductId !== null && (
          <ProductLabelModal
            productId={labelProductId}
            onClose={(loaded) => {
              setLabelProductId(null);
              // Un altro dispositivo può aver confermato o cambiato gli allergeni: si rilegge la ricetta
              // (D58). Se la finestra non ha caricato nulla (rete assente) la pagina resta com'è.
              if (loaded) loadDetail(recipe.id).then(() => setRefusedFor([]));
            }}
            onSaved={() => {
              setLabelProductId(null);
              setRefusedFor([]);
              loadDetail(recipe.id);
            }}
          />
        )}

        {/* Shared Label Preview Modal for past preparations */}
        <LabelPreviewModal {...labelPreview.modal} onClose={labelPreview.close} />
      </div>
    </AnimatedPage>
  );
};

export default RecipeDetail;