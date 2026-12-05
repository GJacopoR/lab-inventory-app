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
/** Queue of pending requests waiting for refresh */
let pendingRequests: Array<(token: string) => void> = [];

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
  (response: import('axios').AxiosResponse) => response,
  async (error: AxiosError) => {
    const originalRequest = error.config as InternalAxiosRequestConfig & { _retry?: boolean };

    // Only handle 401 on API calls (not on auth endpoints themselves)
    if (error.response?.status === 401 && !originalRequest._retry) {
      // Don't auto-refresh on auth endpoints to avoid loops
      const authEndpoints = ['/auth/login', '/auth/refresh', '/auth/logout', '/auth/logout-all'];
      const isAuthEndpoint = authEndpoints.some((ep) => originalRequest.url?.includes(ep));

      if (isAuthEndpoint) {
        // Clear token on auth endpoint failure
        setAccessToken(null);
        return Promise.reject(error);
      }

      originalRequest._retry = true;

      if (isRefreshing) {
        // Wait for ongoing refresh
        return new Promise((resolve, reject) => {
          pendingRequests.push((token: string) => {
            if (originalRequest.headers) {
              originalRequest.headers.Authorization = `Bearer ${token}`;
            }
            resolve(apiClient(originalRequest));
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
        pendingRequests.forEach((cb) => cb(newAccessToken));
        pendingRequests = [];

        // Retry original request
        if (originalRequest.headers) {
          originalRequest.headers.Authorization = `Bearer ${newAccessToken}`;
        }
        return apiClient(originalRequest);
      } catch (refreshError) {
        // Refresh failed - clear token and redirect to login
        setAccessToken(null);
        pendingRequests.forEach((cb) => cb(''));
        pendingRequests = [];

        // Dispatch custom event for auth context to handle
        window.dispatchEvent(new CustomEvent('auth:unauthorized'));

        return Promise.reject(refreshError);
      } finally {
        isRefreshing = false;
      }
    }

    // Network error - server unreachable
    if (!error.response && error.code === 'ECONNABORTED' || error.message === 'Network Error') {
      window.dispatchEvent(new CustomEvent('auth:offline'));
    }

    return Promise.reject(error);
  }
);

export default apiClient;