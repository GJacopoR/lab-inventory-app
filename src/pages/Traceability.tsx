/**
 * Tracciabilità per lotto (D69), in sola lettura per tutti; con canEdit si correggono i lotti di una preparazione.
 * - Ricerca di un numero di lotto, della merce o di un'etichetta (`?q=`).
 * - `?lot=<id>`: da dove è arrivato un lotto e dove è finito: preparazioni che lo indicano, che potrebbero
 *   averlo usato o da cui è stato tolto, e uscite registrate a mano. Ciò che non è controllato va scritto:
 *   in un richiamo un elenco vuoto non deve rassicurare.
 * - `?preparation=<id>`: i lotti di ogni ingrediente. Mai da /labels?prep=, che stampa.
 */
import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Button } from '../components/ui/Button';
import { AnimatedPage } from '../components/ui/PageHeader';
import { CorrectLots } from '../components/CorrectLots';
import { FIELD_CLASS, HINT_CLASS, LABEL_CLASS } from '../components/catalog/shared';
import { useCapabilities } from '../auth/AuthContext';
import { readableError } from '../hooks/usePagedList';
import { getPreparationBackend } from '../repositories/recipeBackendRepository';
import {
  TracedLot,
  TracedPreparation,
  searchLotNumberBackend,
  traceLotBackend,
} from '../repositories/traceabilityRepository';
import { formatDecimal } from '../util/decimal';
import { formatDay, toDay } from '../util/labelDates';
import { expiryText } from '../util/lotExpiry';
import { LOT_SEARCH_MIN_CHARS, lotSearchLink } from '../util/lotNumber';
import { byText, voidedText } from '../util/voidedText';

/** Attesa dopo l'ultimo tasto prima di cercare. */
const SEARCH_DEBOUNCE_MS = 300;

const CARD_CLASS = 'rounded-xl border border-gray-200 bg-white p-4 text-sm text-gray-600 dark:border-brand-700 dark:bg-brand-800 dark:text-gray-300 [overflow-wrap:anywhere]';
const H2_CLASS = 'text-lg font-semibold text-gray-900 dark:text-white';
const AMBER_CLASS = 'text-amber-700 dark:text-amber-300';
const LINK_CLASS = 'inline-flex min-h-[44px] items-center text-sm font-medium text-primary-600 hover:underline dark:text-primary-400';

/** Collegamento a un'altra vista della pagina, senza perdere la ricerca. */
type LinkTo = (target: { lot: number } | { preparation: number }) => string;

const suppliersText = (names: string[]) => names.join(', ') || 'Fornitore non indicato';

const positiveId = (value: string | null) => (value && /^[1-9]\d{0,8}$/.test(value) ? Number(value) : null);

const Traceability: React.FC = () => {
  const { canRead } = useCapabilities();
  const navigate = useNavigate();
  const [params, setParams] = useSearchParams();
  const q = (params.get('q') ?? '').trim();
  const lotId = positiveId(params.get('lot'));
  const preparationId = positiveId(params.get('preparation'));
  const open = lotId !== null || preparationId !== null;

  const [text, setText] = useState(q);
  /** Ultima ricerca messa nell'URL da qui: un valore diverso arriva da Indietro o da un collegamento. */
  const sent = useRef(q);
  useEffect(() => {
    if (q === sent.current) return;
    sent.current = q;
    setText(q);
  }, [q]);
  // Chi apre un risultato mentre scrive ha già scelto: la ricerca in attesa lo richiuderebbe.
  useEffect(() => {
    if (open) setText(sent.current);
  }, [lotId, preparationId]);

  const showResults = (term: string) => {
    sent.current = term;
    // Dai risultati si sostituisce la voce della cronologia; da un lotto aperto Indietro torna al lotto.
    setParams(term ? { q: term } : {}, { replace: !open });
  };
  useEffect(() => {
    const term = text.trim();
    if (term === sent.current) return;
    const timer = setTimeout(() => showResults(term), SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text]);

  const linkTo: LinkTo = (target) =>
    `/traceability?${new URLSearchParams({
      ...(q && { q }),
      ...('lot' in target ? { lot: String(target.lot) } : { preparation: String(target.preparation) }),
    })}`;

  return (
    <AnimatedPage>
      <div className="space-y-4">
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Tracciabilità</h1>
        {!canRead ? (
          <p role="alert" className="text-red-600 dark:text-red-400">Non hai i permessi per vedere la tracciabilità.</p>
        ) : (
          <>
            <form
              role="search"
              onSubmit={(e) => {
                e.preventDefault();
                showResults(text.trim());
              }}
            >
              <label htmlFor="lot-number" className={LABEL_CLASS}>Numero di lotto</label>
              <input
                id="lot-number"
                type="search"
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={100}
                autoComplete="off"
                autoCapitalize="characters"
                aria-describedby="lot-number-hint"
                className={`${FIELD_CLASS} sm:max-w-md`}
              />
              <p id="lot-number-hint" className={HINT_CLASS}>
                Del fornitore o di una tua etichetta, anche solo una parte (almeno {LOT_SEARCH_MIN_CHARS} lettere o cifre). Spazi,
                trattini, barre e punti non contano.
              </p>
            </form>
            {open && (
              <Button
                type="button"
                variant="secondary"
                className="min-h-[44px]"
                onClick={() => (window.history.length > 1 ? navigate(-1) : navigate('/traceability', { replace: true }))}
              >
                ← Indietro
              </Button>
            )}
            {/* Con `key` ogni ricerca e ogni lotto ripartono da capo: una risposta in ritardo non si mostra. */}
            {lotId !== null ? (
              <LotView key={`lot-${lotId}`} id={lotId} linkTo={linkTo} />
            ) : preparationId !== null ? (
              <PreparationLots key={`preparation-${preparationId}`} id={preparationId} linkTo={linkTo} />
            ) : (
              lotSearchLink(q) && <Results key={q} q={q} linkTo={linkTo} />
            )}
          </>
        )}
      </div>
    </AnimatedPage>
  );
};

/** Lettura dal server all'apertura di una vista, con "Riprova". */
function useAnswer<T>(read: () => Promise<T>, errorText: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    setError(null);
    read().then(setData, (err) => setError(readableError(err, errorText)));
  }, [attempt]);
  const waiting = error ? (
    <div className="space-y-2">
      <p role="alert" className="text-red-600 dark:text-red-400">{error}</p>
      <Button type="button" variant="secondary" className="min-h-[44px]" onClick={() => setAttempt((n) => n + 1)}>Riprova</Button>
    </div>
  ) : (
    <p role="status" className="text-gray-600 dark:text-gray-400">Caricamento…</p>
  );
  return { data, setData, waiting };
}

/** Un lotto o una preparazione aperti dal fondo di un elenco si vedono dall'inizio. */
const useFromTop = () =>
  useEffect(() => {
    document.scrollingElement?.scrollTo?.(0, 0);
  }, []);

/** Un numero non trovato non dice che la merce non sia arrivata: che cosa manca e dove guardare. */
const NotFoundHelp: React.FC = () => (
  <div data-testid="not-found-help" className="space-y-1 text-sm text-gray-900 dark:text-white">
    <p>Non vuol dire che la merce non sia mai arrivata. Prova con una parte del numero.</p>
    <p>
      Qui non si trovano la merce caricata senza lotto e i numeri corretti prima di usare il lotto in una preparazione: guarda in
      Movimenti e in Documenti.
    </p>
    <p className="flex gap-6">
      <Link to="/movements" className={LINK_CLASS}>Vai a Movimenti</Link>
      <Link to="/documents" className={LINK_CLASS}>Vai a Documenti</Link>
    </p>
  </div>
);

const Results: React.FC<{ q: string; linkTo: LinkTo }> = ({ q, linkTo }) => {
  const { data, waiting } = useAnswer(() => searchLotNumberBackend(q), 'Ricerca non riuscita');
  if (!data) return waiting;
  const { lots, moreLots, preparations, morePreparations } = data;
  if (lots.length === 0 && preparations.length === 0) {
    return (
      <div className="space-y-2">
        <p role="status" className="text-gray-600 dark:text-gray-400 [overflow-wrap:anywhere]">Nessun lotto e nessuna etichetta con «{q}» nel numero.</p>
        <NotFoundHelp />
      </div>
    );
  }
  const more = <p className={HINT_CLASS}>Ce ne sono altri: scrivi una parte più lunga del numero.</p>;
  return (
    <div className="space-y-6">
      <section aria-label="Lotti della merce" className="space-y-2">
        <h2 className={H2_CLASS}>Lotti della merce</h2>
        {lots.length === 0 && <p className={HINT_CLASS}>Nessuno con questo numero.</p>}
        <ul className="space-y-2">
          {lots.map((lot) => (
            <li key={lot.id}>
              <Link to={linkTo({ lot: lot.id })} data-testid="found-lot" className={`${CARD_CLASS} block hover:shadow-md`}>
                <span className="block text-base font-semibold text-gray-900 dark:text-white">{lot.number}</span>
                {lot.recordedNumber && <span className="block">registrato come {lot.recordedNumber}</span>}
                <span className="block">{lot.productName}</span>
                <span className="block">{suppliersText(lot.supplierNames)} · {expiryText(lot)}</span>
                {lot.loadVoided && <span className={`block ${AMBER_CLASS}`}>Carico annullato</span>}
              </Link>
            </li>
          ))}
        </ul>
        {moreLots && more}
      </section>
      <section aria-label="Etichette" className="space-y-2">
        <h2 className={H2_CLASS}>Etichette</h2>
        {preparations.length === 0 && <p className={HINT_CLASS}>Nessuna con questo numero.</p>}
        <Preparations rows={preparations} linkTo={linkTo} />
        {morePreparations && more}
      </section>
      {/* In fondo: chi cerca una sua etichetta la trova subito. */}
      {lots.length === 0 && <NotFoundHelp />}
    </div>
  );
};

/** Elenco di preparazioni; con `lotNumber` segnala quelle registrate quando il lotto aveva un altro numero. */
const Preparations: React.FC<{ rows: TracedPreparation[]; linkTo: LinkTo; lotNumber?: string }> = ({ rows, linkTo, lotNumber }) => (
  <ul className="space-y-2">
    {rows.map((p) => (
      <li key={p.id}>
        <Link to={linkTo({ preparation: p.id })} data-testid="traced-preparation" className={`${CARD_CLASS} block hover:shadow-md`}>
          <span className="block text-base font-semibold text-gray-900 dark:text-white">{p.recipeName}</span>
          <span className="block font-mono text-primary-700 dark:text-primary-300">Etichetta {p.lotCode}</span>
          <span className="block">Prodotta il {formatDay(p.producedAt)} · {formatDecimal(p.quantity)} {p.unit}</span>
          {lotNumber && p.recordedNumber && p.recordedNumber !== lotNumber && (
            <span className="block">Lotto registrato come {p.recordedNumber}</span>
          )}
          {p.removedAt && <span className={`block ${AMBER_CLASS}`}>Tolto {byText(p.removedByName, p.removedAt)}</span>}
          {p.voided && <span className="block font-semibold text-red-600 dark:text-red-400">Annullata</span>}
        </Link>
      </li>
    ))}
  </ul>
);

const Row: React.FC<{ term: string; children: React.ReactNode }> = ({ term, children }) => (
  <>
    <dt>{term}</dt>
    <dd className="font-medium text-gray-900 dark:text-white">{children}</dd>
  </>
);
const DL_CLASS = 'grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1';

/** Le liste si fermano a 200 righe: il resto va detto. */
const Shown: React.FC<{ shown: number; total: number }> = ({ shown, total }) =>
  total > shown ? <p className={HINT_CLASS}>Qui ci sono le {shown} più recenti su {total}.</p> : null;

const LotView: React.FC<{ id: number; linkTo: LinkTo }> = ({ id, linkTo }) => {
  useFromTop();
  const { data, waiting } = useAnswer(() => traceLotBackend(id), 'Impossibile leggere il lotto');
  if (!data) return waiting;
  const { lot, loads, preparations, preparationsTotal, possible, possibleTotal, possibleSince, removed, removedTotal, unloads, unloadsTotal } = data;
  const sameNumber = lotSearchLink(lot.number);
  const since = `${formatDay(possibleSince)}, ${loads.length > 0 ? 'giorno del primo carico' : "giorno in cui il lotto è stato scritto nell'app"}`;
  return (
    <div className="space-y-6" data-testid="lot-trace">
      <section className="space-y-2" aria-label="Lotto">
        <h2 className={`${H2_CLASS} [overflow-wrap:anywhere]`}>Lotto {lot.number}</h2>
        {(possibleTotal > 0 || removedTotal > 0) && (
          <div
            role="note"
            className="space-y-2 rounded-xl border border-amber-400 bg-amber-50 p-4 font-medium text-amber-900 dark:border-amber-600 dark:bg-amber-900/20 dark:text-amber-200 [overflow-wrap:anywhere]"
          >
            {possibleTotal > 0 && (
              <p data-testid="possible-warning">
                {possibleTotal === 1
                  ? `${preparationsTotal > 0 ? "Un'altra" : 'Una'} preparazione con ${lot.productName} potrebbe averlo usato`
                  : `${preparationsTotal > 0 ? 'Altre ' : ''}${possibleTotal} preparazioni con ${lot.productName} potrebbero averlo usato`}
                : il lotto non è indicato, o uno di quelli indicati non risulta arrivato. L&apos;elenco è in fondo alla pagina.
              </p>
            )}
            {removedTotal > 0 && (
              <p data-testid="removed-warning">
                {removedTotal === 1
                  ? 'Una preparazione indicava questo lotto, poi è stato tolto con una correzione: controllala più sotto.'
                  : `${removedTotal} preparazioni indicavano questo lotto, poi è stato tolto con una correzione: controllale più sotto.`}
              </p>
            )}
          </div>
        )}
        <div className={CARD_CLASS}>
          <dl className={DL_CLASS}>
            <Row term="Prodotto">{lot.productName}</Row>
            <Row term={lot.supplierNames.length > 1 ? 'Fornitori' : 'Fornitore'}>{lot.supplierNames.join(', ') || 'Non indicato'}</Row>
            <Row term="Scadenza"><span className={lot.expired ? AMBER_CLASS : undefined}>{expiryText(lot)}</span></Row>
            <Row term="Giacenza">{formatDecimal(lot.stock)} {lot.unit}</Row>
          </dl>
          {lot.loadVoided && <p className={`mt-2 ${AMBER_CLASS}`}>Carico annullato: la merce non risulta arrivata.</p>}
          {loads.length === 0 && <p className={`mt-2 ${AMBER_CLASS}`}>Nessun carico registrato nell&apos;app.</p>}
        </div>
        {sameNumber && <Link to={sameNumber} className={LINK_CLASS}>Cerca questo numero in tutti i prodotti</Link>}
      </section>

      {loads.length > 0 && (
        <section className="space-y-2" aria-label="Arrivato con">
          <h2 className={H2_CLASS}>Arrivato con</h2>
          <ul className="space-y-2">
            {loads.map((load) => (
              <li key={load.id} data-testid="lot-load" className={CARD_CLASS}>
                <span className="block font-medium text-gray-900 dark:text-white">{load.documentName ?? 'Carico senza documento'}</span>
                <span className="block">{load.supplierName ?? 'Fornitore non indicato'}</span>
                <span className="block">
                  {formatDay(toDay(new Date(load.createdAt)))} · {load.voidedAt ? <s>{formatDecimal(load.quantity)} {lot.unit}</s> : `${formatDecimal(load.quantity)} ${lot.unit}`}
                  {load.createdByName && ` · registrato da ${load.createdByName}`}
                </span>
                {load.voidedAt && (
                  <span className="block text-red-600 dark:text-red-400">
                    <span className="font-semibold">Annullato</span> {voidedText(load.voidedByName, load.voidedAt, load.voidReason)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="space-y-2" aria-label="Usato in">
        <h2 className={H2_CLASS}>Usato in</h2>
        {preparations.length === 0 && <p className="text-gray-900 dark:text-white">Nessuna preparazione indica questo lotto.</p>}
        <Preparations rows={preparations} linkTo={linkTo} lotNumber={lot.number} />
        <Shown shown={preparations.length} total={preparationsTotal} />
        <p data-testid="trace-limits" className={`${HINT_CLASS} [overflow-wrap:anywhere]`}>
          {possibleTotal === 0 && `Dal ${since}, ${preparationsTotal > 0 ? "nessun'altra" : 'nessuna'} preparazione con ${lot.productName} è senza lotto o ne indica uno che non risulta arrivato. `}
          Non sono controllate le preparazioni senza lotto fatte prima {possibleTotal === 0 ? 'di quel giorno' : `del ${since}`}, quelle
          annullate e quelle del vecchio archivio: se non indicano questo lotto, qui non compaiono. Se la stessa merce è registrata
          anche con un altro prodotto, cerca anche lì.
        </p>
      </section>

      {unloadsTotal > 0 && (
        <section className="space-y-2" aria-label="Uscite registrate a mano">
          <h2 className={H2_CLASS}>Uscite registrate a mano</h2>
          <p className={HINT_CLASS}>Scarichi fatti in Movimenti: merce usata, venduta, ceduta o buttata. Dov&apos;è andata lo dice solo la nota.</p>
          <ul className="space-y-2">
            {unloads.map((unload) => (
              <li key={unload.id} data-testid="lot-unload" className={CARD_CLASS}>
                <span className="block font-medium text-gray-900 dark:text-white">{unload.note?.trim() || 'Senza nota'}</span>
                <span className="block">
                  {formatDay(toDay(new Date(unload.createdAt)))} · {formatDecimal(unload.quantity)} {lot.unit}
                  {unload.createdByName && ` · registrato da ${unload.createdByName}`}
                </span>
              </li>
            ))}
          </ul>
          <Shown shown={unloads.length} total={unloadsTotal} />
        </section>
      )}

      {removedTotal > 0 && (
        <section className="space-y-2" aria-label="Tolto con una correzione">
          <h2 className={H2_CLASS}>Tolto con una correzione</h2>
          <p className={HINT_CLASS}>Queste preparazioni indicavano il lotto e adesso no. Controlla che la correzione sia giusta.</p>
          <Preparations rows={removed} linkTo={linkTo} lotNumber={lot.number} />
          <Shown shown={removed.length} total={removedTotal} />
        </section>
      )}

      {possibleTotal > 0 && (
        <section className="space-y-2" aria-label="Potrebbero averlo usato">
          <h2 className={H2_CLASS}>Potrebbero averlo usato</h2>
          <p className={HINT_CLASS}>
            Non hanno il lotto di {lot.productName}, oppure ne indicano uno con il carico annullato, che quel giorno non risultava
            arrivato. Aprile e controlla: se ricordi quello giusto, indicalo. Se era giusto quello che c&apos;è, toglilo, salva e
            indicalo di nuovo.
          </p>
          <Preparations rows={possible} linkTo={linkTo} />
          <Shown shown={possible.length} total={possibleTotal} />
        </section>
      )}
    </div>
  );
};

const PreparationLots: React.FC<{ id: number; linkTo: LinkTo }> = ({ id, linkTo }) => {
  useFromTop();
  const { canEdit } = useCapabilities();
  const { data: view, setData: setView, waiting } = useAnswer(() => getPreparationBackend(id), 'Impossibile leggere la preparazione');
  const [correcting, setCorrecting] = useState(false);
  if (!view) return waiting;
  const { label, ingredientLots, removedLots } = view;
  return (
    <div className="space-y-6" data-testid="preparation-lots">
      <section className="space-y-2" aria-label="Preparazione">
        <h2 className={`${H2_CLASS} [overflow-wrap:anywhere]`}>Etichetta {view.lotCode}</h2>
        <div className={CARD_CLASS}>
          <dl className={DL_CLASS}>
            <Row term="Ricetta">{label.foodNameSnapshot}</Row>
            <Row term="Prodotta il">{formatDay(toDay(new Date(label.producedAt)))}</Row>
            <Row term="Quantità">{formatDecimal(label.producedQuantity)} {label.producedUnit}</Row>
            <Row term="Preparata da">{label.operatorName}</Row>
          </dl>
          {view.voidedAt && (
            <p className="mt-2 text-red-600 dark:text-red-400">
              <span className="font-semibold">Annullata</span> {voidedText(view.voidedByName, view.voidedAt, view.voidReason)}
            </p>
          )}
        </div>
      </section>

      <section className="space-y-2" aria-label="Lotti degli ingredienti">
        <h2 className={H2_CLASS}>Lotti degli ingredienti</h2>
        {view.imported ? (
          <p className="text-gray-900 dark:text-white">
            Questa preparazione viene dal vecchio archivio, che non registrava i lotti degli ingredienti: non si possono sapere né aggiungere.
          </p>
        ) : ingredientLots === null ? (
          <p className="text-gray-900 dark:text-white">Il server non ha mandato i lotti di questa preparazione: riprova più tardi.</p>
        ) : (
          <>
            <ul className="space-y-2">
              {label.ingredientSnapshot.map((ingredient) => {
                const lots = ingredientLots.filter((l) => String(l.productId) === ingredient.itemId);
                const removed = removedLots.filter((l) => String(l.productId) === ingredient.itemId);
                return (
                  <li key={ingredient.itemId} data-testid="traced-ingredient" className={CARD_CLASS}>
                    <h3 className="font-semibold text-gray-900 dark:text-white">{ingredient.itemName}</h3>
                    {lots.length === 0 && <p className={AMBER_CLASS}>Lotto non indicato</p>}
                    {lots.map((lot) => (
                      <Link key={lot.id} to={linkTo({ lot: lot.id })} className="block min-h-[44px] py-2">
                        <span className="block font-medium text-primary-600 underline dark:text-primary-400">{lot.number}</span>{' '}
                        {lot.recordedNumber !== lot.number && <span className="block">registrato come {lot.recordedNumber}</span>}{' '}
                        <span className="block">{suppliersText(lot.supplierNames)} · {expiryText(lot)}</span>{' '}
                        {lot.expiredWhenUsed && <span className={`block ${AMBER_CLASS}`}>Era già scaduto il giorno della produzione</span>}{' '}
                        {lot.loadVoided && <span className={`block ${AMBER_CLASS}`}>Carico annullato: quel giorno non risultava arrivato</span>}{' '}
                        <span className="block text-xs">Indicato {byText(lot.addedByName, lot.addedAt)}</span>
                      </Link>
                    ))}
                    {removed.map((lot) => (
                      <Link key={lot.id} to={linkTo({ lot: lot.id })} data-testid="removed-lot" className="block min-h-[44px] py-2">
                        Tolto: <span className="font-medium text-primary-600 underline dark:text-primary-400">{lot.number}</span>
                        {lot.recordedNumber !== lot.number && ` (registrato come ${lot.recordedNumber})`}, {byText(lot.removedByName, lot.removedAt)}
                      </Link>
                    ))}
                  </li>
                );
              })}
            </ul>
            {canEdit && view.lotsEditable && (
              <Button type="button" variant="primary" className="min-h-[44px]" onClick={() => setCorrecting(true)}>Correggi lotti</Button>
            )}
          </>
        )}
      </section>
      {correcting && <CorrectLots preparation={view} onClose={() => setCorrecting(false)} onChanged={setView} />}
    </div>
  );
};

export default Traceability;
