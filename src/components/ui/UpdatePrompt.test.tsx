// D41: banner di aggiornamento del service worker, anche per un aggiornamento che arriva con
// l'app aperta, e ricarica quando il nuovo service worker prende il controllo.
// D62: il controllo parte all'avvio e quando l'app torna visibile, al massimo ogni 5 minuti.
import { describe, it, expect, vi, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';
import { UpdatePrompt } from './UpdatePrompt';
import { __resetAppUpdateForTests } from '../../util/appUpdate';

type Listener = () => void;

function installServiceWorker({ waiting, controller }: { waiting: boolean; controller: boolean }) {
  const regListeners: Record<string, Listener[]> = {};
  const swListeners: Record<string, Listener[]> = {};
  const postMessage = vi.fn();
  const reg: any = {
    active: controller ? {} : null,
    waiting: waiting ? { postMessage } : null,
    installing: null,
    update: vi.fn(async () => undefined),
    addEventListener: (type: string, cb: Listener) => { (regListeners[type] ||= []).push(cb); },
  };
  const sw = {
    controller: controller ? {} : null,
    getRegistration: vi.fn(async () => reg),
    addEventListener: vi.fn((type: string, cb: Listener) => { (swListeners[type] ||= []).push(cb); }),
  };
  Object.defineProperty(navigator, 'serviceWorker', { value: sw, configurable: true });
  return { reg, sw, postMessage, regListeners, swListeners };
}

afterEach(() => {
  cleanup();
  __resetAppUpdateForTests();
  vi.useRealTimers();
  delete (navigator as any).serviceWorker;
});

describe('UpdatePrompt', () => {
  it('aggiornamento in attesa: banner; "Aggiorna ora" invia SKIP_WAITING e ricarica al cambio di controller', async () => {
    const { postMessage, swListeners } = installServiceWorker({ waiting: true, controller: true });
    render(<UpdatePrompt />);
    fireEvent.click(await screen.findByRole('button', { name: 'Aggiorna ora' }));
    await act(async () => undefined);
    expect(postMessage).toHaveBeenCalledWith({ type: 'SKIP_WAITING' });
    expect(swListeners.controllerchange).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Aggiorna ora' })).toBeNull();
  });

  it('aggiornamento installato con l\'app aperta: il banner compare senza ricaricare', async () => {
    const { reg, regListeners } = installServiceWorker({ waiting: false, controller: true });
    render(<UpdatePrompt />);
    await act(async () => undefined);
    expect(screen.queryByRole('button', { name: 'Aggiorna ora' })).toBeNull();
    const stateListeners: Listener[] = [];
    const installing = { state: 'installing', addEventListener: (_: string, cb: Listener) => stateListeners.push(cb) };
    reg.installing = installing;
    act(() => regListeners.updatefound.forEach((cb) => cb()));
    installing.state = 'installed';
    act(() => stateListeners.forEach((cb) => cb()));
    expect(screen.getByRole('button', { name: 'Aggiorna ora' })).toBeInTheDocument();
  });

  it('controllo all\'avvio e quando l\'app torna visibile, al massimo ogni 5 minuti (D62)', async () => {
    vi.useFakeTimers();
    const { reg } = installServiceWorker({ waiting: false, controller: true });
    render(<UpdatePrompt />);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(reg.update).toHaveBeenCalledTimes(1);

    const showApp = () => act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => { await vi.advanceTimersByTimeAsync(4 * 60_000); });
    await showApp();
    expect(reg.update).toHaveBeenCalledTimes(1);

    // Dopo 5 minuti si ricontrolla: la versione nuova è pronta e il banner compare senza riaprire l'app.
    reg.update.mockImplementation(async () => { reg.waiting = { postMessage: vi.fn() }; });
    await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
    await showApp();
    expect(reg.update).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: 'Aggiorna ora' })).toBeInTheDocument();
  });

  it('primo avvio (nessun controller): nessun banner', async () => {
    installServiceWorker({ waiting: true, controller: false });
    render(<UpdatePrompt />);
    await act(async () => undefined);
    expect(screen.queryByRole('button', { name: 'Aggiorna ora' })).toBeNull();
  });
});
