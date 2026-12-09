// D14: useAuth distingue 401 da offline, ripristina la sessione e spiega la sessione scaduta.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act, waitFor } from '@testing-library/react';

vi.mock('../api/auth', () => ({
  me: vi.fn(),
  refresh: vi.fn(),
  login: vi.fn(),
  logout: vi.fn(),
  logoutAll: vi.fn(),
}));
vi.mock('../api/client', () => ({ setAccessToken: vi.fn() }));

import { login, me } from '../api/auth';
import { setAccessToken } from '../api/client';
import { useAuth } from './useAuth';
import { OFFLINE_MESSAGE } from '../api/authErrors';

const user = { id: 1, username: 'admin', email: 'a@b.c', role: 'admin' as const, capabilities: ['canRead'], is_active: true };
const http = (status: number) => Object.assign(new Error(`HTTP ${status}`), { isAxiosError: true, response: { status, data: {} } });
const network = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });

beforeEach(() => {
  vi.mocked(me).mockReset();
  vi.mocked(login).mockReset();
  vi.mocked(setAccessToken).mockReset();
});

describe('useAuth', () => {
  it('401 all\'avvio: non autenticato, NON offline', async () => {
    vi.mocked(me).mockRejectedValue(http(401));
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.user).toBeNull();
    expect(result.current.isOffline).toBe(false);
    expect(result.current.connectionMessage).toBeNull();
  });

  it('rete assente o 5xx all\'avvio: offline con messaggio; Riprova ripristina la sessione', async () => {
    vi.mocked(me).mockRejectedValueOnce(network);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    expect(result.current.isOffline).toBe(true);
    expect(result.current.connectionMessage).toBe(OFFLINE_MESSAGE);

    vi.mocked(me).mockRejectedValueOnce(http(503));
    await act(() => result.current.retryConnection());
    expect(result.current.connectionMessage).toContain('HTTP 503');

    vi.mocked(me).mockResolvedValueOnce(user);
    await act(() => result.current.retryConnection());
    expect(result.current.user?.username).toBe('admin');
    expect(result.current.isOffline).toBe(false);
  });

  it('login: imposta il token Bearer e azzera "sessione scaduta"', async () => {
    vi.mocked(me).mockRejectedValueOnce(http(401)).mockResolvedValue(user);
    vi.mocked(login).mockResolvedValue({ access_token: 'tok', token_type: 'bearer', expires_in: 900 });
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isLoading).toBe(false));
    await act(async () => {
      await result.current.login({ username: 'admin', password: 'x' });
    });
    expect(setAccessToken).toHaveBeenCalledWith('tok');
    expect(result.current.user?.username).toBe('admin');
    expect(result.current.sessionExpired).toBe(false);
  });

  it('sessione rifiutata dal server durante l\'uso: utente fuori e messaggio di sessione scaduta', async () => {
    vi.mocked(me).mockResolvedValue(user);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user).not.toBeNull());
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:unauthorized'));
    });
    expect(result.current.user).toBeNull();
    expect(result.current.sessionExpired).toBe(true);
    expect(setAccessToken).toHaveBeenCalledWith(null);
  });

  it('rete persa durante l\'uso: l\'utente resta dentro; al ritorno della rete il banner sparisce', async () => {
    vi.mocked(me).mockResolvedValue(user);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.user).not.toBeNull());
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:offline'));
    });
    expect(result.current.isOffline).toBe(true);
    expect(result.current.user).not.toBeNull();
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:online'));
    });
    expect(result.current.isOffline).toBe(false);
  });

  it('avvio senza backend: quando il server torna (auth:online) la sessione si recupera da sola', async () => {
    vi.mocked(me).mockRejectedValueOnce(network).mockResolvedValueOnce(user);
    const { result } = renderHook(() => useAuth());
    await waitFor(() => expect(result.current.isOffline).toBe(true));
    act(() => {
      window.dispatchEvent(new CustomEvent('auth:online'));
    });
    await waitFor(() => expect(result.current.user?.username).toBe('admin'));
    expect(me).toHaveBeenCalledTimes(2);
  });
});
