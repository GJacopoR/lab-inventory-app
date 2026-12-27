import { useState, useEffect, useCallback, useRef } from 'react';
import { me, refresh, logout as apiLogout, logoutAll as apiLogoutAll, login as apiLogin } from '../api/auth';
import type { MeResponse, LoginRequest, LoginResponse } from '../api/auth';
import { setAccessToken, signalOffline } from '../api/client';
import { classifyAuthError, connectionErrorMessage } from '../api/authErrors';

/** Hook return type */
export interface UseAuthReturn {
  /** Current user from /auth/me */
  user: MeResponse | null;
  /** Capabilities as string array */
  capabilities: string[];
  /** True while initial /auth/me check is in progress */
  isLoading: boolean;
  /** True if the backend is unreachable or failing (never for a 401) */
  isOffline: boolean;
  /** Message for the offline / server-error state, null when connected */
  connectionMessage: string | null;
  /** True when a session ended (refresh refused): the login page explains it */
  sessionExpired: boolean;
  /** Login with username/password */
  login: (credentials: LoginRequest) => Promise<LoginResponse>;
  /** Logout current session */
  logout: () => Promise<void>;
  /** Logout all sessions for current user */
  logoutAll: () => Promise<void>;
  /** Manually trigger refresh */
  refreshAuth: () => Promise<void>;
  /** Check the backend again (Riprova): restores the session if the server is back */
  retryConnection: () => Promise<void>;
}

/** Capability enum for type safety */
export const Capability = {
  CAN_READ: 'canRead',
  CAN_CREATE: 'canCreate',
  CAN_EDIT: 'canEdit',
  CAN_DELETE: 'canDelete',
  CAN_ACCESS_SETTINGS: 'canAccessSettings',
  CAN_PRINT_LABELS: 'canPrintLabels',
} as const;

/** Convert backend capabilities to frontend format */
function mapCapabilities(caps: string[] | undefined): string[] {
  return (caps ?? []).map((c) => c.replace(/^can/, 'can').toLowerCase());
}

/** Check if user has a specific capability */
export function hasCapability(user: MeResponse | null, capability: string): boolean {
  if (!user) return false;
  return user.capabilities.some((c) => c.toLowerCase() === capability.toLowerCase());
}

export function useAuth(): UseAuthReturn {
  const [user, setUser] = useState<MeResponse | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(false);
  const [connectionMessage, setConnectionMessage] = useState<string | null>(null);
  const [sessionExpired, setSessionExpired] = useState(false);
  const refreshIntervalRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);
  const userRef = useRef<MeResponse | null>(null);

  const markOffline = useCallback((error: unknown) => {
    if (!isMountedRef.current) return;
    setIsOffline(true);
    setConnectionMessage(connectionErrorMessage(error));
  }, []);

  const markOnline = useCallback(() => {
    if (!isMountedRef.current) return;
    setIsOffline(false);
    setConnectionMessage(null);
  }, []);

  const applyUser = useCallback((next: MeResponse | null) => {
    userRef.current = next;
    if (isMountedRef.current) setUser(next);
  }, []);

  /**
   * Fetch /auth/me and update state. Returns true if the user is authenticated.
   * 401 = not authenticated (never "offline"); no response or 5xx = offline/server error,
   * and the current user (if any) is kept: the session is not lost because of the network.
   */
  const fetchMe = useCallback(async (): Promise<boolean> => {
    try {
      const data = await me();
      applyUser(data);
      markOnline();
      return true;
    } catch (error) {
      const kind = classifyAuthError(error);
      if (kind === 'unauthorized' || kind === 'forbidden') {
        applyUser(null);
        markOnline();
      } else if (userRef.current) {
        signalOffline(error); // la prossima risposta riuscita toglie il banner
      } else {
        // Senza utente `auth:online` rilancia /auth/me: con un 429 sarebbe una catena senza fine (D57).
        markOffline(error);
      }
      return false;
    } finally {
      if (isMountedRef.current) {
        setIsLoading(false);
      }
    }
  }, [applyUser, markOnline, markOffline]);

  /** Stop background refresh timer */
  const stopRefreshTimer = useCallback(() => {
    if (refreshIntervalRef.current) {
      clearInterval(refreshIntervalRef.current);
      refreshIntervalRef.current = null;
    }
  }, []);

  /** Session ended by the server (refresh refused): back to login with an explanation. */
  const endSession = useCallback(() => {
    stopRefreshTimer();
    setAccessToken(null);
    if (userRef.current && isMountedRef.current) setSessionExpired(true);
    applyUser(null);
    if (isMountedRef.current) setIsLoading(false);
  }, [applyUser, stopRefreshTimer]);

  /** Start background refresh timer (every 10 minutes, token expires in 15) */
  const startRefreshTimer = useCallback(() => {
    if (refreshIntervalRef.current) {
      clearInterval(refreshIntervalRef.current);
    }
    refreshIntervalRef.current = window.setInterval(async () => {
      try {
        const r = await refresh();
        setAccessToken(r.access_token);
        await fetchMe();
      } catch (error) {
        const kind = classifyAuthError(error);
        if (kind === 'unauthorized' || kind === 'forbidden') {
          endSession();
        } else {
          // Rete o server: la sessione resta, si riprova al prossimo giro o con "Riprova";
          // il banner sparisce già alla prossima risposta riuscita.
          signalOffline(error);
        }
      }
    }, 10 * 60 * 1000);
  }, [fetchMe, endSession]);

  /** Login: call API, store the Bearer token, then fetch user */
  const login = useCallback(async (credentials: LoginRequest) => {
    const response = await apiLogin(credentials);
    setAccessToken(response.access_token);
    if (isMountedRef.current) setSessionExpired(false);
    markOnline();
    // Fetch user to get capabilities; start the background refresh only if it succeeded.
    if (await fetchMe()) {
      startRefreshTimer();
    }
    return response;
  }, [fetchMe, startRefreshTimer, markOnline]);

  /** Logout current session */
  const logout = useCallback(async () => {
    stopRefreshTimer();
    try {
      await apiLogout();
    } finally {
      setAccessToken(null);
      applyUser(null);
    }
  }, [stopRefreshTimer, applyUser]);

  /** Logout all sessions */
  const logoutAll = useCallback(async () => {
    stopRefreshTimer();
    try {
      await apiLogoutAll();
    } finally {
      setAccessToken(null);
      applyUser(null);
    }
  }, [stopRefreshTimer, applyUser]);

  /** Manual refresh trigger */
  const refreshAuth = useCallback(async () => {
    const r = await refresh();
    setAccessToken(r.access_token);
    await fetchMe();
  }, [fetchMe]);

  /** "Riprova": check the backend again; resumes the session (and the refresh timer) if possible. */
  const retryConnection = useCallback(async () => {
    if (await fetchMe()) {
      if (!refreshIntervalRef.current) startRefreshTimer();
    }
  }, [fetchMe, startRefreshTimer]);

  // Initial auth check on mount
  useEffect(() => {
    isMountedRef.current = true;
    // Una sola chiamata /auth/me al mount. `user` NON è una dipendenza dell'effect:
    // fetchMe crea un nuovo oggetto user a ogni risposta, e con `user` nelle dipendenze
    // l'effect si rieseguiva in ciclo (GET /auth/me continui, timer di refresh fermato).
    fetchMe().then((authenticated) => {
      if (authenticated && isMountedRef.current) {
        startRefreshTimer();
      }
    });

    // Eventi dall'interceptor axios: sessione finita, rete persa, rete tornata.
    const handleUnauthorized = () => endSession();
    const handleOffline = (e: Event) => markOffline((e as CustomEvent).detail);
    const handleOnline = () => {
      markOnline();
      // Avvio senza backend: appena il server risponde si recupera la sessione dal cookie.
      if (!userRef.current) fetchMe();
    };
    // Il browser torna in rete: si ricontrolla il backend.
    const handleBrowserOnline = () => {
      fetchMe().then((ok) => ok && !refreshIntervalRef.current && startRefreshTimer());
    };

    window.addEventListener('auth:unauthorized', handleUnauthorized);
    window.addEventListener('auth:offline', handleOffline);
    window.addEventListener('auth:online', handleOnline);
    window.addEventListener('online', handleBrowserOnline);

    return () => {
      isMountedRef.current = false;
      stopRefreshTimer();
      window.removeEventListener('auth:unauthorized', handleUnauthorized);
      window.removeEventListener('auth:offline', handleOffline);
      window.removeEventListener('auth:online', handleOnline);
      window.removeEventListener('online', handleBrowserOnline);
    };
  }, [fetchMe, startRefreshTimer, stopRefreshTimer, endSession, markOffline, markOnline]);

  // Derived capabilities
  const capabilities = user ? mapCapabilities(user.capabilities) : [];

  return {
    user,
    capabilities,
    isLoading,
    isOffline,
    connectionMessage,
    sessionExpired,
    login,
    logout,
    logoutAll,
    refreshAuth,
    retryConnection,
  };
}
