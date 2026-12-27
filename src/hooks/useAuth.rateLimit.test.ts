// D57: useAuth con il client vero. Il rinnovo della sessione rifiutato da nginx (429), dal server
// (503) o dalla rete non è una sessione finita, e non deve far partire altre richieste a catena.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import apiClient, { __resetClientStateForTests, getAccessToken, setAccessToken } from '../api/client';
import { TOO_MANY_REQUESTS_MESSAGE } from '../util/online';
import { useAuth } from './useAuth';

const user = { id: 1, username: 'anna', email: 'a@b.c', role: 'operatore', capabilities: ['canRead'], is_active: true };
const originalAdapter = apiClient.defaults.adapter;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

function httpError(status: number, config: InternalAxiosRequestConfig) {
  return new AxiosError(`HTTP ${status}`, String(status), config, {}, { data: '<html></html>', status, statusText: '', headers: {}, config } as never);
}

/** Backend: /auth/me risponde dopo qualche millisecondo, 401 finché la sessione non è rinnovata. */
let meCalls = 0;
let renewed = false;
const adapter: AxiosAdapter = async (config) => {
  meCalls += 1;
  await wait(5);
  if (!renewed) throw httpError(401, config);
  return { data: user, status: 200, statusText: 'OK', headers: {}, config };
};

beforeEach(() => {
  __resetClientStateForTests();
  meCalls = 0;
  renewed = false;
  apiClient.defaults.adapter = adapter;
});
afterEach(() => {
  apiClient.defaults.adapter = originalAdapter;
  vi.restoreAllMocks();
});

describe('useAuth: rinnovo della sessione non riuscito', () => {
  it('429 sul rinnovo: nessuna catena di richieste; "Riprova" ripristina la sessione', async () => {
    // nginx rifiuta subito, prima del backend: il rinnovo fallisce più in fretta di /auth/me.
    const post = vi.spyOn(axios, 'post').mockImplementation((_u, _b, cfg) => Promise.reject(httpError(429, cfg as never)));
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(() => result.current.retryConnection());
    await act(() => wait(150));
    // Una richiesta all'avvio e una con "Riprova".
    expect(meCalls).toBe(2);
    expect(post).toHaveBeenCalledTimes(2);
    expect(result.current.isOffline).toBe(true);
    expect(result.current.connectionMessage).toBe(TOO_MANY_REQUESTS_MESSAGE);
    expect(result.current.sessionExpired).toBe(false);

    post.mockImplementation(async () => {
      renewed = true;
      return { data: { access_token: 'nuovo' } };
    });
    await act(() => result.current.retryConnection());
    await waitFor(() => expect(result.current.user?.username).toBe('anna'));
    expect(result.current.isOffline).toBe(false);
  });

  it.each([429, 503, undefined])('durante l\'uso, rinnovo con esito %s: utente e token restano', async (status) => {
    renewed = true;
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user).not.toBeNull());
    setAccessToken('vecchio');
    renewed = false; // il token è scaduto
    vi.spyOn(axios, 'post').mockImplementation((_u, _b, cfg) =>
      Promise.reject(status ? httpError(status, cfg as never) : new AxiosError('Network Error', 'ERR_NETWORK', cfg as never, {})),
    );
    await act(async () => {
      await expect(apiClient.get('/lots')).rejects.toBeDefined();
    });
    expect(result.current.user?.username).toBe('anna');
    expect(getAccessToken()).toBe('vecchio');
    expect(result.current.sessionExpired).toBe(false);
    expect(result.current.isOffline).toBe(true);
    // Il motivo è quello vero: con un 429 il server è raggiungibile.
    if (status === 429) expect(result.current.connectionMessage).toBe(TOO_MANY_REQUESTS_MESSAGE);
    if (status === 503) expect(result.current.connectionMessage).toContain('HTTP 503');
    if (status === undefined) expect(result.current.connectionMessage).toContain('Server non raggiungibile');
  });

  it.each([429, 503])('rinnovo periodico rifiutato (%i): il banner sparisce alla prima richiesta riuscita', async (status) => {
    renewed = true;
    const timers = vi.spyOn(window, 'setInterval');
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user).not.toBeNull());
    const renew = timers.mock.calls.find(([, ms]) => ms === 10 * 60 * 1000)![0] as () => Promise<void>;
    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/auth/refresh') throw httpError(status, config);
      return adapter(config);
    };
    await act(() => renew());
    expect(result.current.isOffline).toBe(true);
    expect(result.current.connectionMessage).toContain(status === 429 ? TOO_MANY_REQUESTS_MESSAGE : 'HTTP 503');
    await act(async () => {
      await apiClient.get('/lots');
    });
    expect(result.current.isOffline).toBe(false);
    expect(result.current.connectionMessage).toBeNull();
    expect(result.current.user?.username).toBe('anna');
  });

  it('"Riprova" rifiutato durante l\'uso (503): il banner sparisce alla prima richiesta riuscita', async () => {
    renewed = true;
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user).not.toBeNull());
    apiClient.defaults.adapter = async (config) => {
      if (config.url === '/auth/me') throw httpError(503, config);
      return adapter(config);
    };
    await act(() => result.current.retryConnection());
    expect(result.current.isOffline).toBe(true);
    await act(async () => {
      await apiClient.get('/lots');
    });
    expect(result.current.isOffline).toBe(false);
  });

  it('429 su /auth/me senza utente: nessuna catena di richieste', async () => {
    let calls = 0;
    apiClient.defaults.adapter = async (config) => {
      calls += 1;
      await wait(5);
      throw httpError(429, config);
    };
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(() => result.current.retryConnection());
    await act(() => wait(150));
    expect(calls).toBe(2);
    expect(result.current.connectionMessage).toBe(TOO_MANY_REQUESTS_MESSAGE);
  });
});
