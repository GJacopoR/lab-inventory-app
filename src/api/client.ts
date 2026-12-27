import axios, { AxiosError, AxiosInstance, InternalAxiosRequestConfig } from 'axios';

/**
 * API base URL from Vite env. It ALREADY includes the version prefix (`/api/v1`):
 * e.g. `/api/v1` (same origin, nginx/Vite proxy) or `http://localhost:8010/api/v1` (E2E).
 * Repository paths must be relative to it (`/lots`, never `/api/v1/lots`):
 * src/api/apiUrls.test.ts enforces this.
 */
const API_BASE = (import.meta.env.VITE_API_BASE || '/api/v1').replace(/\/+$/, '');

/** Base URL actually used by apiClient (exported for links that bypass axios, e.g. window.open). */
export const API_BASE_URL = API_BASE;

/** Absolute-or-same-origin URL for an API path relative to the base (e.g. `/documents/1/file`). */
export const apiUrl = (path: string): string => `${API_BASE}${path.startsWith('/') ? path : `/${path}`}`;

/** Create axios instance */
const apiClient: AxiosInstance = axios.create({
  baseURL: API_BASE,
  withCredentials: true, // Send/receive cookies (refresh_token)
  headers: {
    'Content-Type': 'application/json',
  },
  timeout: 30000,
});

/** Track if we're currently refreshing to avoid multiple simultaneous refreshes */
let isRefreshing = false;
/** Queue of pending requests waiting for refresh (rejected if the refresh fails). */
let pendingRequests: Array<{ resolve: (token: string) => void; reject: (error: unknown) => void }> = [];

/**
 * Stato di rete segnalato all'app (D14): `auth:offline` quando una richiesta non riceve risposta,
 * `auth:online` alla prima risposta riuscita dopo. Un 401 non è mai "offline".
 */
let offlineSignaled = false;
/** `detail` è l'errore: l'app ne ricava il motivo (rete, 5xx, 429), D57. Anche per useAuth: chi mostra
 *  il banner senza passare di qui non riceve poi `auth:online`, e il banner resta. */
export function signalOffline(error: unknown) {
  offlineSignaled = true;
  window.dispatchEvent(new CustomEvent('auth:offline', { detail: error }));
}
function signalOnline() {
  if (offlineSignaled) {
    offlineSignaled = false;
    window.dispatchEvent(new CustomEvent('auth:online'));
  }
}
/** Solo per i test. */
export const __resetClientStateForTests = () => {
  isRefreshing = false;
  pendingRequests = [];
  offlineSignaled = false;
  accessTokenMemory = null;
};

/** Get access token from memory (set by useAuth) */
let accessTokenMemory: string | null = null;

export const setAccessToken = (token: string | null) => {
  accessTokenMemory = token;
};

export const getAccessToken = () => accessTokenMemory;

/** Add auth header to requests */
apiClient.interceptors.request.use((config: InternalAxiosRequestConfig) => {
  const token = getAccessToken();
  if (token && config.headers) {
    config.headers.Authorization = `Bearer ${token}`;
  }
  return config;
});

/** Handle 401 responses with automatic token refresh */
apiClient.interceptors.response.use(
  (response: import('axios').AxiosResponse) => {
    signalOnline();
    return response;
  },
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };
    // Il server ha risposto: la rete c'è. Con un 401 decide il rinnovo qui sotto: segnalarla prima
    // rilanciava /auth/me a ogni rinnovo rifiutato (429), in una catena senza fine (D57).
    if (error.response && error.response.status !== 401) signalOnline();

    // Only handle 401 on API calls (not on auth endpoints themselves)
    if (error.response?.status === 401 && !originalRequest._retry) {
      // Don't auto-refresh on auth endpoints to avoid loops
      const authEndpoints = ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/logout-all'];
      const isAuthEndpoint = authEndpoints.some((ep) => originalRequest.url?.includes(ep));

      if (isAuthEndpoint) {
        // Clear token on auth endpoint failure
        setAccessToken(null);
        signalOnline();
        return Promise.reject(error);
      }

      originalRequest._retry = true;

      if (isRefreshing) {
        // Wait for ongoing refresh (a single refresh for concurrent 401s, no loop)
        return new Promise((resolve, reject) => {
          pendingRequests.push({
            resolve: (token: string) => {
              if (originalRequest.headers) {
                originalRequest.headers.Authorization = `Bearer ${token}`;
              }
              resolve(apiClient(originalRequest));
            },
            reject,
          });
        });
      }

      isRefreshing = true;

      try {
        // Call refresh endpoint (uses refresh_token cookie automatically)
        const response = await axios.post(
          `${API_BASE}/auth/refresh`,
          {},
          { withCredentials: true }
        );

        const newAccessToken = response.data.access_token;
        setAccessToken(newAccessToken);

        // Notify all waiting requests
        pendingRequests.forEach((p) => p.resolve(newAccessToken));
        pendingRequests = [];
        signalOnline();

        // Retry original request
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        }
        return apiClient(originalRequest);
      } catch (refreshError) {
        const refreshStatus = (refreshError as AxiosError)?.response?.status;
        pendingRequests.forEach((p) => p.reject(refreshError));
        pendingRequests = [];
        if (refreshStatus === 401 || refreshStatus === 403) {
          // Sessione davvero finita: token via e ritorno al login.
          setAccessToken(null);
          signalOnline();
          window.dispatchEvent(new CustomEvent('auth:unauthorized'));
        } else {
          // Rete assente, server in errore o troppe richieste (429): NON è una sessione scaduta,
          // l'utente resta dentro e la richiesta si potrà ripetere quando il server risponde.
          signalOffline(refreshError);
        }
        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Nessuna risposta (rete assente, timeout): server non raggiungibile
    if (!error.response) {
      signalOffline(error);
    }

    return Promise.reject(error);
  }
);

export default apiClient;