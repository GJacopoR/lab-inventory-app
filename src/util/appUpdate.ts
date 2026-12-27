/**
 * Versione nuova dell'app (D62). Il service worker nuovo si installa in background e aspetta
 * "Aggiorna ora" (registerType 'prompt'): fino ad allora il telefono usa e stampa la versione vecchia.
 * Qui si chiede al browser se ce n'è una, la si attiva e si ferma la stampa delle etichette.
 *
 * Senza service worker (sviluppo, primo avvio, browser che non lo supporta), offline o se il
 * server non risponde in tempo non c'è nessun aggiornamento noto e l'app funziona come sempre.
 */
import { useSyncExternalStore } from 'react';

/** Attesa massima di un controllo: la stampa deve restare vicina al tocco (Safari su iPhone). */
export const UPDATE_CHECK_TIMEOUT_MS = 1500;
/** Un controllo riuscito vale per questo tempo: la stampa seguente parte subito. */
export const UPDATE_CHECK_FRESH_MS = 60_000;

/** 'installing': trovata, si sta scaricando; 'ready': pronta, aspetta "Aggiorna ora". */
export type AppUpdateState = 'none' | 'installing' | 'ready';

let registration: ServiceWorkerRegistration | undefined;
/** Versione attiva al primo controllo: è quella del codice che gira in questa pagina. */
let pageVersion: ServiceWorker | null = null;
let checkedAt = -Infinity;
let running: Promise<void> | null = null;
let printPending = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((listener) => listener());

// La pagina ha un controller se l'ha servita una versione installata. Nella prima sessione dopo
// l'installazione non c'è ancora, ma da quando esiste una versione attiva gli aggiornamenti valgono anche lì.
const isControlled = () => 'serviceWorker' in navigator && !!navigator.serviceWorker.controller;

export function appUpdateState(): AppUpdateState {
  if (!registration) return 'none';
  // Attivata da un'altra scheda (o da sola, se nessuna pagina ha un controller): finché questa pagina
  // non si ricarica qui gira ancora la versione vecchia.
  if (registration.active !== pageVersion) return 'ready';
  if (registration.waiting || registration.installing?.state === 'installed') return 'ready';
  return registration.installing ? 'installing' : 'none';
}

function watch(reg: ServiceWorkerRegistration) {
  if (reg === registration) return;
  registration = reg;
  pageVersion = reg.active;
  // 'redundant' (installazione fallita) riporta lo stato a 'none': la stampa si sblocca.
  const watchInstalling = () => {
    reg.installing?.addEventListener('statechange', notify);
    notify();
  };
  reg.addEventListener('updatefound', watchInstalling);
  watchInstalling();
}

async function check(): Promise<void> {
  const reg = await navigator.serviceWorker.getRegistration();
  if (!reg?.active) return; // primo avvio: la prima versione si sta ancora installando
  watch(reg);
  if (appUpdateState() === 'none') await reg.update();
  checkedAt = Date.now();
  notify();
}

const isFresh = () => Date.now() - checkedAt < UPDATE_CHECK_FRESH_MS;

/** Cerca una versione nuova: al massimo UPDATE_CHECK_TIMEOUT_MS, senza mai fallire. */
export async function checkForAppUpdate(): Promise<AppUpdateState> {
  if ('serviceWorker' in navigator && !isFresh()) {
    running ??= Promise.race([
      check().catch(() => undefined),
      new Promise<void>((resolve) => setTimeout(resolve, UPDATE_CHECK_TIMEOUT_MS)),
    ]).finally(() => {
      running = null;
    });
    await running;
  }
  return appUpdateState();
}

/**
 * Stampa la pagina, a meno che ci sia una versione nuova dell'app: in quel caso non stampa e
 * l'anteprima mostra l'avviso (`useAppUpdate`). Se la risposta è già nota la stampa parte subito,
 * dentro il tocco; altrimenti aspetta il controllo in corso. `stillWanted` = l'etichetta è ancora aperta.
 */
export function printIfCurrent(stillWanted: () => boolean): void {
  if ((!isControlled() && !registration) || isFresh() || appUpdateState() !== 'none') {
    if (appUpdateState() === 'none') window.print();
    return;
  }
  if (printPending) return; // un solo foglio anche con due tocchi durante l'attesa
  printPending = true;
  checkForAppUpdate().then((state) => {
    printPending = false;
    if (state === 'none' && stillWanted()) window.print();
  });
}

/** Attiva la versione nuova (SKIP_WAITING) e ricarica la pagina quando prende il controllo. */
export function applyAppUpdate(): void {
  if (!('serviceWorker' in navigator)) return;
  navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
  navigator.serviceWorker.getRegistration().then((reg) => {
    const activate = (worker: ServiceWorker) => {
      // Una pagina senza controller (prima sessione) non riceve controllerchange.
      if (!isControlled()) {
        worker.addEventListener('statechange', () => worker.state === 'activated' && window.location.reload());
      }
      worker.postMessage({ type: 'SKIP_WAITING' });
    };
    const installing = reg?.installing;
    if (reg?.waiting) activate(reg.waiting);
    else if (installing) {
      installing.addEventListener('statechange', () => installing.state === 'installed' && activate(installing));
    } else window.location.reload(); // già attivata, es. da un'altra scheda
  });
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Stato dell'aggiornamento, sempre attuale (anche se arriva con la pagina aperta). */
export const useAppUpdate = (): AppUpdateState => useSyncExternalStore(subscribe, appUpdateState);

/** Solo per i test. */
export const __resetAppUpdateForTests = () => {
  registration = undefined;
  pageVersion = null;
  checkedAt = -Infinity;
  running = null;
  printPending = false;
};
