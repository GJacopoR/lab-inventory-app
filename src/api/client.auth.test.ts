// D14: interceptor di apiClient. Rete assente ≠ sessione scaduta; un solo refresh; nessun loop.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import axios, { AxiosError, type AxiosAdapter, type InternalAxiosRequestConfig } from 'axios';
import apiClient, { __resetClientStateForTests, getAccessToken, setAccessToken } from './client';

const events: string[] = [];
const listener = (e: Event) => events.push(e.type);
const originalAdapter = apiClient.defaults.adapter;

function respond(config: InternalAxiosRequestConfig, status: number, data: unknown = {}) {
  const response = { data, status, statusText: String(status), headers: {}, config };
  if (status >= 400) {
    return Promise.reject(new AxiosError(`HTTP ${status}`, String(status), config, {}, response as never));
  }
  return Promise.resolve(response);
}
function networkError(config: InternalAxiosRequestConfig) {
  return Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', config, {}));
}

beforeEach(() => {
  __resetClientStateForTests();
  events.length = 0;
  for (const t of ['auth:offline', 'auth:online', 'auth:unauthorized']) window.addEventListener(t, listener);
});
afterEach(() => {
  for (const t of ['auth:offline', 'auth:online', 'auth:unauthorized']) window.removeEventListener(t, listener);
  apiClient.defaults.adapter = originalAdapter;
  vi.restoreAllMocks();
});

describe('apiClient interceptor', () => {
  it('rete assente: evento offline, nessun logout; alla prima risposta riuscita evento online', async () => {
    let fail = true;
    apiClient.defaults.adapter = ((config) => (fail ? networkError(config) : respond(config, 200, { ok: 1 }))) as AxiosAdapter;
    await expect(apiClient.get('/lots')).rejects.toThrow('Network Error');
    expect(events).toEqual(['auth:offline']);
    fail = false;
    await apiClient.get('/lots');
    await apiClient.get('/lots');
    expect(events).toEqual(['auth:offline', 'auth:online']);
  });

  it('401 con refresh riuscito: una sola chiamata di refresh per più richieste, poi ripetute con il nuovo token', async () => {
    const seen: (string | undefined)[] = [];
    apiClient.defaults.adapter = ((config) => {
      const auth = config.headers?.Authorization as string | undefined;
      seen.push(auth);
      return auth === 'Bearer nuovo' ? respond(config, 200, { ok: 1 }) : respond(config, 401);
    }) as AxiosAdapter;
    const post = vi.spyOn(axios, 'post').mockImplementation(
      () => new Promise((r) => setTimeout(() => r({ data: { access_token: 'nuovo' } }), 10)) as never,
    );
    const [a, b] = await Promise.all([apiClient.get('/lots'), apiClient.get('/products')]);
    expect(a.status).toBe(200);
    expect(b.status).toBe(200);
    expect(post).toHaveBeenCalledTimes(1);
    expect(getAccessToken()).toBe('nuovo');
    expect(events).not.toContain('auth:unauthorized');
  });

  it('401 e refresh rifiutato (401): token azzerato ed evento unauthorized, senza ripetere all\'infinito', async () => {
    setAccessToken('vecchio');
    let calls = 0;
    apiClient.defaults.adapter = ((config) => {
      calls += 1;
      return respond(config, 401);
    }) as AxiosAdapter;
    const post = vi.spyOn(axios, 'post').mockImplementation((url, _b, cfg) =>
      Promise.reject(new AxiosError('HTTP 401', '401', cfg as never, {}, { status: 401, data: {}, headers: {}, statusText: '401', config: cfg } as never)),
    );
    await expect(apiClient.get('/lots')).rejects.toBeDefined();
    expect(post).toHaveBeenCalledTimes(1);
    expect(calls).toBe(1);
    expect(getAccessToken()).toBeNull();
    expect(events).toEqual(['auth:unauthorized']);
  });

  it('401 e refresh senza rete: NON è una sessione scaduta (offline, nessun logout)', async () => {
    setAccessToken('vecchio');
    apiClient.defaults.adapter = ((config) => respond(config, 401)) as AxiosAdapter;
    vi.spyOn(axios, 'post').mockImplementation((url, _b, cfg) =>
      Promise.reject(new AxiosError('Network Error', 'ERR_NETWORK', cfg as never, {})),
    );
    await expect(apiClient.get('/lots')).rejects.toThrow('Network Error');
    expect(events).toEqual(['auth:offline']);
    expect(getAccessToken()).toBe('vecchio');
  });

  it.each([429, 503])('401 e refresh con %i: nessun logout, e "online" non viene annunciato', async (status) => {
    // D57: l'annuncio faceva ripartire /auth/me, che riceveva un altro 401, e così via.
    setAccessToken('vecchio');
    apiClient.defaults.adapter = ((config) => respond(config, 401)) as AxiosAdapter;
    vi.spyOn(axios, 'post').mockImplementation((_u, _b, cfg) =>
      Promise.reject(new AxiosError(`HTTP ${status}`, String(status), cfg as never, {}, { status, data: '<html></html>', headers: {}, statusText: '', config: cfg } as never)),
    );
    await expect(apiClient.get('/lots')).rejects.toBeDefined();
    await expect(apiClient.get('/lots')).rejects.toBeDefined();
    expect(events).toEqual(['auth:offline', 'auth:offline']);
    expect(getAccessToken()).toBe('vecchio');
  });

  it('password sbagliata dopo un periodo offline: il server risponde, quindi si torna online', async () => {
    apiClient.defaults.adapter = networkError as AxiosAdapter;
    await expect(apiClient.post('/auth/login', {})).rejects.toBeDefined();
    apiClient.defaults.adapter = ((config) => respond(config, 401)) as AxiosAdapter;
    await expect(apiClient.post('/auth/login', {})).rejects.toBeDefined();
    expect(events).toEqual(['auth:offline', 'auth:online']);
  });

  it('401 sugli endpoint di autenticazione: nessun refresh (niente loop)', async () => {
    apiClient.defaults.adapter = ((config) => respond(config, 401)) as AxiosAdapter;
    const post = vi.spyOn(axios, 'post');
    await expect(apiClient.post('/auth/refresh')).rejects.toBeDefined();
    await expect(apiClient.post('/auth/login', {})).rejects.toBeDefined();
    expect(post).not.toHaveBeenCalled();
    expect(events).toEqual([]);
  });
});
