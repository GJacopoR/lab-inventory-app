// D62: con una versione nuova dell'app in attesa l'etichetta non si stampa (pulsante e stampa
// automatica); senza versione nuova, offline o senza service worker si stampa come sempre, una volta.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../../auth/AuthContext', () => ({ useCapabilities: () => ({ canRead: true, canDelete: false }) }));
vi.mock('../../repositories/recipeBackendRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../repositories/recipeBackendRepository')>()),
  listPreparationsBackend: vi.fn(),
  getPreparationBackend: vi.fn(),
}));

import backendResponse from '../../test/fixtures/backendPreparation.json';
import * as repo from '../../repositories/recipeBackendRepository';
import { UPDATE_CHECK_TIMEOUT_MS, __resetAppUpdateForTests } from '../../util/appUpdate';
import Labels from '../../pages/Labels';
import { LabelPreviewModal } from './LabelPreviewModal';

const view = repo.mapPreparation(backendResponse);
const MESSAGE = "C'è una versione nuova dell'app: aggiorna prima di stampare.";
const AUTO_PRINT_MS = 500;

/** Service worker finto: EventTarget veri, così gli eventi del browser si possono simulare. */
function installServiceWorker(update: () => Promise<unknown> = async () => undefined) {
  const reg = Object.assign(new EventTarget(), {
    active: {} as unknown,
    waiting: null as unknown,
    installing: null as unknown,
    update: vi.fn(update),
  });
  const container = Object.assign(new EventTarget(), { controller: reg.active, getRegistration: vi.fn(async () => reg) });
  Object.defineProperty(navigator, 'serviceWorker', { value: container, configurable: true });
  return { reg, container };
}
const worker = (state = 'installed') => Object.assign(new EventTarget(), { state, postMessage: vi.fn() });

const print = vi.fn();
const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const tapPrint = () => fireEvent.click(screen.getByRole('button', { name: 'Stampa etichetta' }));
const modal = (isOpen = true) => <LabelPreviewModal isOpen={isOpen} onClose={() => undefined} preparation={view.label} />;

beforeEach(() => {
  vi.useFakeTimers();
  print.mockReset();
  vi.stubGlobal('print', print);
  vi.mocked(repo.listPreparationsBackend).mockReset().mockResolvedValue([view]);
  vi.mocked(repo.getPreparationBackend).mockReset().mockResolvedValue(view);
});
afterEach(() => {
  cleanup();
  __resetAppUpdateForTests();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  delete (navigator as { serviceWorker?: unknown }).serviceWorker;
});

describe('"Stampa etichetta" (D62)', () => {
  it('senza service worker: stampa subito, dentro il tocco', () => {
    render(modal());
    tapPrint();
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('controllo già concluso all\'apertura: al tocco la stampa parte subito, senza altre attese', async () => {
    const { reg } = installServiceWorker();
    render(modal());
    await wait(0);
    expect(reg.update).toHaveBeenCalledTimes(1);
    tapPrint();
    expect(print).toHaveBeenCalledTimes(1);
    expect(reg.update).toHaveBeenCalledTimes(1);
  });

  it('versione nuova in attesa: niente stampa, avviso nell\'anteprima e "Aggiorna ora" la attiva', async () => {
    const { reg, container } = installServiceWorker();
    const waiting = worker();
    reg.waiting = waiting;
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(modal());
    await wait(0);
    expect(screen.getByTestId('label-update-needed')).toHaveTextContent(MESSAGE);
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
    expect(document.querySelector('.print-label')!.textContent).not.toContain('versione nuova');

    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    await wait(0);
    expect(waiting.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(reload).not.toHaveBeenCalled();
    container.dispatchEvent(new Event('controllerchange'));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(print).not.toHaveBeenCalled();
  });

  it('versione nuova trovata dal controllo: la si attiva appena finisce di installarsi', async () => {
    const { reg } = installServiceWorker();
    const installing = worker('installing');
    reg.update.mockImplementation(async () => {
      reg.installing = installing;
      reg.dispatchEvent(new Event('updatefound'));
    });
    render(modal());
    tapPrint(); // tocco prima della risposta: aspetta il controllo e non stampa
    await wait(0);
    expect(screen.getByTestId('label-update-needed')).toHaveTextContent(MESSAGE);
    expect(print).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    await wait(0);
    expect(installing.postMessage).not.toHaveBeenCalled();
    installing.state = 'installed';
    act(() => { installing.dispatchEvent(new Event('statechange')); });
    expect(installing.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('versione nuova accettata in un\'altra scheda: qui gira ancora la vecchia, non si stampa finché non si ricarica', async () => {
    const { reg, container } = installServiceWorker();
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(modal());
    await wait(0);
    const next = worker('installing');
    reg.installing = next;
    act(() => { reg.dispatchEvent(new Event('updatefound')); });
    // L'altra scheda la attiva: prende il controllo anche di questa, che però non si ricarica.
    Object.assign(reg, { installing: null, active: next });
    container.controller = next;
    next.state = 'activated';
    act(() => {
      next.dispatchEvent(new Event('statechange'));
      container.dispatchEvent(new Event('controllerchange'));
    });
    await wait(61_000);

    expect(screen.getByTestId('label-update-needed')).toHaveTextContent(MESSAGE);
    tapPrint();
    await wait(UPDATE_CHECK_TIMEOUT_MS);
    expect(print).not.toHaveBeenCalled();
    expect(reload).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    await wait(0);
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('prima sessione dopo l\'installazione (pagina senza controller): versione nuova trovata, niente stampa, poi si ricarica', async () => {
    const { reg, container } = installServiceWorker();
    container.controller = null;
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    const next = worker('installing');
    reg.update.mockImplementation(async () => {
      reg.installing = next;
      reg.dispatchEvent(new Event('updatefound'));
    });
    render(modal());
    await wait(0);
    expect(screen.getByTestId('label-update-needed')).toHaveTextContent(MESSAGE);
    tapPrint();
    expect(print).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    await wait(0);
    const become = (state: string) => act(() => { next.state = state; next.dispatchEvent(new Event('statechange')); });
    become('installed');
    // Il browser non manda controllerchange a una pagina senza controller.
    Object.assign(reg, { installing: null, active: next });
    become('activating');
    expect(reload).not.toHaveBeenCalled();
    become('activated');
    expect(reload).toHaveBeenCalledTimes(1);
  });

  it('installazione fallita: l\'avviso sparisce e si torna a stampare; al tentativo seguente va toccato di nuovo', async () => {
    const { reg } = installServiceWorker();
    const installing = worker('installing');
    reg.installing = installing;
    render(modal());
    await wait(0);
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    expect(screen.getByRole('button', { name: 'Aggiornamento in corso…' })).toBeInTheDocument();
    reg.installing = null;
    installing.state = 'redundant';
    act(() => { installing.dispatchEvent(new Event('statechange')); });
    expect(screen.queryByTestId('label-update-needed')).toBeNull();
    tapPrint();
    expect(print).toHaveBeenCalledTimes(1);

    const next = worker();
    reg.waiting = next;
    act(() => { reg.dispatchEvent(new Event('updatefound')); });
    fireEvent.click(screen.getByRole('button', { name: 'Aggiorna ora' }));
    await wait(0);
    expect(next.postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
  });

  it('server che non risponde: due tocchi, una sola stampa allo scadere dell\'attesa', async () => {
    installServiceWorker(() => new Promise(() => undefined));
    render(modal());
    tapPrint();
    tapPrint();
    await wait(UPDATE_CHECK_TIMEOUT_MS - 1);
    expect(print).not.toHaveBeenCalled();
    await wait(1);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('offline: il controllo fallisce e si stampa', async () => {
    installServiceWorker(() => Promise.reject(new TypeError('Failed to fetch')));
    render(modal());
    tapPrint();
    await wait(0);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('anteprima chiusa durante l\'attesa: nessuna stampa, nemmeno riaprendola', async () => {
    installServiceWorker(() => new Promise(() => undefined));
    const { rerender } = render(modal());
    tapPrint();
    rerender(modal(false));
    rerender(modal());
    await wait(2 * UPDATE_CHECK_TIMEOUT_MS);
    expect(print).not.toHaveBeenCalled();
  });
});

describe('Stampa automatica da ?prep= (D39, D62)', () => {
  const openFromRecipe = async () => {
    render(<MemoryRouter initialEntries={['/labels?prep=42']}><Labels /></MemoryRouter>);
    await wait(0);
    expect(screen.getByRole('heading', { name: 'Anteprima etichetta' })).toBeInTheDocument();
  };

  it('nessuna versione nuova: una sola stampa dopo 500 ms, come prima', async () => {
    installServiceWorker();
    await openFromRecipe();
    await wait(AUTO_PRINT_MS - 1);
    expect(print).not.toHaveBeenCalled();
    await wait(1);
    expect(print).toHaveBeenCalledTimes(1);
    await wait(10_000);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('versione nuova in attesa: nessuna stampa e avviso; ?prep= resta per dopo la ricarica', async () => {
    const { reg } = installServiceWorker();
    reg.waiting = worker();
    await openFromRecipe();
    await wait(10_000);
    expect(print).not.toHaveBeenCalled();
    expect(screen.getByTestId('label-update-needed')).toHaveTextContent(MESSAGE);
    cleanup();

    // Dopo "Aggiorna ora": stessa pagina, nessun service worker in attesa.
    __resetAppUpdateForTests();
    reg.waiting = null;
    await openFromRecipe();
    await wait(AUTO_PRINT_MS);
    expect(print).toHaveBeenCalledTimes(1);
  });

  it('chiusa mentre si aspetta il server: nessuna stampa', async () => {
    installServiceWorker(() => new Promise(() => undefined));
    await openFromRecipe();
    await wait(AUTO_PRINT_MS);
    fireEvent.click(screen.getAllByRole('button', { name: 'Chiudi' }).at(-1)!);
    await wait(10_000);
    expect(print).not.toHaveBeenCalled();
  });
});
