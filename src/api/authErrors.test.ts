// D14: un 401 non è "offline"; messaggi di login comprensibili.
import { describe, it, expect } from 'vitest';
import { classifyAuthError, connectionErrorMessage, loginErrorMessage, OFFLINE_MESSAGE } from './authErrors';
import { TOO_MANY_REQUESTS_MESSAGE } from '../util/online';

const http = (status: number, detail?: unknown, headers: Record<string, string> = {}) => ({
  isAxiosError: true,
  response: { status, data: { detail }, headers },
});
const network = { isAxiosError: true, code: 'ERR_NETWORK', message: 'Network Error' };
const timeout = { isAxiosError: true, code: 'ECONNABORTED', message: 'timeout of 10000ms exceeded' };

describe('classifyAuthError', () => {
  it('distingue 401, 403, 429, rete/timeout e 5xx', () => {
    expect(classifyAuthError(http(401))).toBe('unauthorized');
    expect(classifyAuthError(http(403))).toBe('forbidden');
    expect(classifyAuthError(http(429))).toBe('rate_limited');
    expect(classifyAuthError(network)).toBe('offline');
    expect(classifyAuthError(timeout)).toBe('offline');
    expect(classifyAuthError(http(503))).toBe('server');
    expect(classifyAuthError(http(422))).toBe('other');
    expect(classifyAuthError(new Error('boh'))).toBe('other');
  });
});

describe('loginErrorMessage', () => {
  it('401: credenziali; 403: utente disattivato; rete: server non raggiungibile', () => {
    expect(loginErrorMessage(http(401, 'Credenziali non valide'))).toBe('Credenziali non valide.');
    expect(loginErrorMessage(http(403, 'Utente disattivato'))).toBe('Utente disattivato');
    expect(loginErrorMessage(network)).toBe(OFFLINE_MESSAGE);
    expect(loginErrorMessage(timeout)).toBe(OFFLINE_MESSAGE);
  });

  it('429: messaggio del server oppure minuti da Retry-After', () => {
    expect(loginErrorMessage(http(429, 'Troppi tentativi di accesso falliti: riprova tra 11 minuti')))
      .toBe('Troppi tentativi di accesso falliti: riprova tra 11 minuti');
    expect(loginErrorMessage(http(429, undefined, { 'retry-after': '635' })))
      .toBe('Troppi tentativi di accesso falliti: riprova tra 11 minuti.');
  });

  it('429 di nginx (né dettaglio né Retry-After): non parla di tentativi falliti (D57)', () => {
    expect(loginErrorMessage(http(429))).toBe(TOO_MANY_REQUESTS_MESSAGE);
    expect(connectionErrorMessage(http(429))).toBe(TOO_MANY_REQUESTS_MESSAGE);
  });

  it('5xx e 422 (validazione FastAPI, dettaglio a lista) restano stringhe leggibili', () => {
    expect(loginErrorMessage(http(503))).toBe('Il server non risponde correttamente (HTTP 503). Riprova tra poco.');
    expect(loginErrorMessage(http(422, [{ msg: 'Field required' }]))).toBe('Inserisci nome utente e password.');
  });

  it('connectionErrorMessage: 5xx con il codice, altrimenti server non raggiungibile', () => {
    expect(connectionErrorMessage(http(502))).toContain('HTTP 502');
    expect(connectionErrorMessage(network)).toBe(OFFLINE_MESSAGE);
    expect(connectionErrorMessage(undefined)).toBe(OFFLINE_MESSAGE);
  });
});
