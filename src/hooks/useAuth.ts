import { useState, useEffect, useCallback, useRef } from 'react';
import { me, refresh, logout as apiLogout, logoutAll as apiLogoutAll, login as apiLogin } from '../api/auth';
import type { MeResponse, LoginRequest, LoginResponse } from '../api/auth';

/** Hook return type */
export interface UseAuthReturn {
  /** Current user from /auth/me */
  user: MeResponse | null;
  /** Capabilities as string array */
  capabilities: string[];
  /** True while initial /auth/me check is in progress */
  isLoading: boolean;
  /** True if backend is unreachable */
  isOffline: boolean;
  /** Login with username/password */
  login: (credentials: LoginRequest) => Promise<LoginResponse>;
  /** Logout current session */
  logout: () => Promise<void>;
  /** Logout all sessions for current user */
  logoutAll: () => Promise<void>;
  /** Manually trigger refresh */
  refreshAuth: () => Promise<void>;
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
  const refreshIntervalRef = useRef<number | null>(null);
  const isMountedRef = useRef(true);

  /** Fetch /auth/me and update state. Returns true if the user is authenticated. */
  const fetchMe = useCallback(async (): Promise<boolean> => {
    try {
      const data = await me();
      if (isMountedRef.current) {
        setUser(data);
        setIsOffline(false);
      }
      return true;
    } catch (error) {
      // 401 = not authenticated, other errors = server issue
      if (isMountedRef.current) {
        if (error instanceof Response && error.status === 401) {
          setUser(null);
        } else {
          setIsOffline(true);
        }
      }
      return false;
    } finally {
      if (isMountedRef.current) {
        setIsLoading(false);
      }
    }
  }, []);

  /** Start background refresh timer (every 10 minutes, token expires in 15) */
  const startRefreshTimer = useCallback(() => {
    if (refreshIntervalRef.current) {
      clearInterval(refreshIntervalRef.current);
    }
    // Refresh at 10 minutes (token lasts 15)
    refreshIntervalRef.current = window.setInterval(async () => {
      try {
        await refresh();
        await fetchMe();
      } catch {
        // Refresh failed - will be handled by interceptor on next request
        console.debug('Background refresh failed');
      }
    }, 10 * 60 * 1000);
  }, [fetchMe]);

  /** Stop background refresh timer */
  const stopRefreshTimer = useCallback(() => {
    if (refreshIntervalRef.current) {
      clearInterval(refreshIntervalRef.current);
      refreshIntervalRef.current = null;
    }
  }, []);

  /** Login: call API, then fetch user */
  const login = useCallback(async (credentials: LoginRequest) => {
    const response = await apiLogin(credentials);
    // Access token is in response, refresh cookie is set by backend
    // Fetch user to get capabilities; start the background refresh only if it succeeded.
    if (await fetchMe()) {
      startRefreshTimer();
    }
    return response;
  }, [fetchMe, startRefreshTimer]);

  /** Logout current session */
  const logout = useCallback(async () => {
    stopRefreshTimer();
    try {
      await apiLogout();
    } finally {
      if (isMountedRef.current) {
        setUser(null);
      }
    }
  }, [stopRefreshTimer]);

  /** Logout all sessions */
  const logoutAll = useCallback(async () => {
    stopRefreshTimer();
    try {
      await apiLogoutAll();
    } finally {
      if (isMountedRef.current) {
        setUser(null);
      }
    }
  }, [stopRefreshTimer]);

  /** Manual refresh trigger */
  const refreshAuth = useCallback(async () => {
    await refresh();
    await fetchMe();
  }, [fetchMe]);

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

    // Listen for auth events from axios interceptor
    const handleUnauthorized = () => {
      if (isMountedRef.current) {
        setUser(null);
        stopRefreshTimer();
        setIsLoading(false);
      }
    };

    const handleOffline = () => {
      if (isMountedRef.current) {
        setIsOffline(true);
      }
    };

    window.addEventListener('auth:unauthorized', handleUnauthorized);
    window.addEventListener('auth:offline', handleOffline);

    return () => {
      isMountedRef.current = false;
      stopRefreshTimer();
      window.removeEventListener('auth:unauthorized', handleUnauthorized);
      window.removeEventListener('auth:offline', handleOffline);
    };
  }, [fetchMe, startRefreshTimer, stopRefreshTimer]);

  // Derived capabilities
  const capabilities = user ? mapCapabilities(user.capabilities) : [];

  return {
    user,
    capabilities,
    isLoading,
    isOffline,
    login,
    logout,
    logoutAll,
    refreshAuth,
  };
}