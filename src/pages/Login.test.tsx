// D14: messaggi della pagina di login (credenziali, troppi tentativi, rete) e ripresa.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, cleanup } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

const auth = {
  login: vi.fn(),
  retryConnection: vi.fn(async () => undefined),
  isLoading: false,
  isOffline: false,
  connectionMessage: null as string | null,
  sessionExpired: false,
};
vi.mock('../auth/AuthContext', () => ({ useAuth: () => auth }));

import Login from './Login';

const submit = () => {
  fireEvent.change(screen.getAllByRole('textbox')[0], { target: { value: 'admin' } });
  fireEvent.change(document.querySelector('input[type="password"]')!, { target: { value: 'sbagliata' } });
  fireEvent.click(screen.getByRole('button', { name: /Entra/ }));
};

beforeEach(() => {
  auth.login.mockReset();
  auth.retryConnection.mockClear();
  auth.isOffline = false;
  auth.connectionMessage = null;
  auth.sessionExpired = false;
});
afterEach(() => cleanup());

describe('Login', () => {
  it('suggerimenti degli account demo solo nelle build di sviluppo (D56)', async () => {
    const placeholders = async (dev: boolean) => {
      vi.stubEnv('DEV', dev);
      vi.resetModules();
      const { default: Page } = await import('./Login');
      render(<MemoryRouter><Page /></MemoryRouter>);
      const found = [...document.querySelectorAll('input')].map((i) => i.getAttribute('placeholder'));
      cleanup();
      vi.unstubAllEnvs();
      return found;
    };
    expect(await placeholders(true)).toEqual(['admin, operatore, o lettura', 'password']);
    expect(await placeholders(false)).toEqual([null, null]);
  });

  it('i due campi hanno un nome per i lettori di schermo anche senza suggerimenti (D56)', () => {
    render(<MemoryRouter><Login /></MemoryRouter>);
    expect(screen.getByLabelText('Username')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
  });

  it.each([
    [{ isAxiosError: true, response: { status: 401, data: { detail: 'Credenziali non valide' } } }, 'Credenziali non valide.'],
    [{ isAxiosError: true, response: { status: 429, data: { detail: 'Troppi tentativi di accesso falliti: riprova tra 11 minuti' }, headers: {} } },
      'Troppi tentativi di accesso falliti: riprova tra 11 minuti'],
    [{ isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' }, 'Server non raggiungibile. Verifica la connessione e riprova.'],
    [{ isAxiosError: true, response: { status: 422, data: { detail: [{ msg: 'Field required' }] } } }, 'Inserisci nome utente e password.'],
  ])('errore di login → messaggio comprensibile (%#)', async (error, message) => {
    auth.login.mockRejectedValue(error);
    render(<MemoryRouter><Login /></MemoryRouter>);
    submit();
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
  });

  it('sessione scaduta: spiegazione sopra il form', () => {
    auth.sessionExpired = true;
    render(<MemoryRouter><Login /></MemoryRouter>);
    expect(screen.getByTestId('session-expired')).toHaveTextContent('Sessione scaduta: accedi di nuovo.');
  });

  it('server non raggiungibile all\'avvio: messaggio e Riprova', async () => {
    auth.isOffline = true;
    auth.connectionMessage = 'Server non raggiungibile. Verifica la connessione e riprova.';
    render(<MemoryRouter><Login /></MemoryRouter>);
    expect(screen.getByTestId('login-offline')).toHaveTextContent('Server non raggiungibile');
    fireEvent.click(screen.getByRole('button', { name: 'Riprova' }));
    expect(auth.retryConnection).toHaveBeenCalledTimes(1);
  });
});
