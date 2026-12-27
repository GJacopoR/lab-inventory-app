import React, { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { SectionContainer } from '../components/ui/SectionContainer';
import { Button } from '../components/ui/Button';
import { useAuth } from '../auth/AuthContext';
import { AnimatedPage } from '../components/ui/PageHeader';
import { loginErrorMessage, SESSION_EXPIRED_MESSAGE } from '../api/authErrors';

/** Suggerimenti degli account demo: solo nelle build di sviluppo, dove quegli account esistono (D56). */
const DEMO_HINTS = import.meta.env.DEV
  ? { username: 'admin, operatore, o lettura', password: 'password' }
  : { username: undefined, password: undefined };

/**
 * Login screen with server-side authentication.
 */
const Login: React.FC = () => {
  const { login, isLoading: authLoading, isOffline, connectionMessage, sessionExpired, retryConnection } = useAuth();
  const [retrying, setRetrying] = useState(false);
  const navigate = useNavigate();
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  const isLoading = authLoading || loading;

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await login({ username, password });
      navigate('/dashboard', { replace: true });
    } catch (err: any) {
      // 401 credenziali, 403 utente disattivato, 429 troppi tentativi, rete, 5xx (D14):
      // sempre una stringa comprensibile, mai il dettaglio grezzo del server.
      setError(loginErrorMessage(err));
    } finally {
      setLoading(false);
    }
  };

  return (
    <AnimatedPage>
      <main className="min-h-screen flex items-center justify-center px-4 relative">
        {/* Background image placeholder with overlay - gracefully degrades if no image */}
        <div
          className="absolute inset-0 bg-cover bg-center bg-no-repeat"
          style={{
            backgroundImage: `url(${import.meta.env.BASE_URL}inventoryBg.avif)`,
            backgroundColor: '#f9fafb', // Fallback color matching light theme
          }}
          aria-hidden="true"
        >
          {/* Soft overlay for text readability */}
          <div className="absolute inset-0 bg-black/50" />
        </div>

        <SectionContainer className="relative max-w-md mx-auto bg-white dark:bg-brand-800 rounded-xl border border-gray-200 dark:border-brand-700 shadow-lg p-8 ring-2 ring-brand-500/20">
          <h1 className="text-4xl font-bold text-brand-900 dark:text-brand-100 mb-4 text-center">Lab Inventory PWA</h1>
          <p className="text-center text-gray-600 dark:text-gray-400 mb-6">
            Accedi con le tue credenziali.
          </p>
          <form onSubmit={handleLogin} className="space-y-4">
            {sessionExpired && !error && (
              <p className="text-amber-700 dark:text-amber-300 mb-2" role="status" data-testid="session-expired">{SESSION_EXPIRED_MESSAGE}</p>
            )}
            {isOffline && !error && (
              <div className="text-amber-700 dark:text-amber-300 mb-2 flex items-center gap-2" role="status" data-testid="login-offline">
                <span className="flex-1">{connectionMessage}</span>
                <button
                  type="button"
                  className="underline font-medium disabled:opacity-50"
                  disabled={retrying}
                  onClick={async () => {
                    setRetrying(true);
                    try {
                      await retryConnection();
                    } finally {
                      setRetrying(false);
                    }
                  }}
                >
                  {retrying ? 'Verifica…' : 'Riprova'}
                </button>
              </div>
            )}
            {error && <p className="text-red-600 dark:text-red-400 mb-2" role="alert">{error}</p>}
            <div>
              <label htmlFor="login-username" className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">
                Username
              </label>
              <input
                id="login-username"
                type="text"
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                placeholder={DEMO_HINTS.username}
                required
                disabled={isLoading}
                autoComplete="username"
              />
            </div>
            <div>
              <label htmlFor="login-password" className="block text-sm font-medium mb-2 text-gray-700 dark:text-gray-300">
                Password
              </label>
              <input
                id="login-password"
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full px-3 py-2 border border-gray-300 dark:border-brand-600 rounded-xl bg-white dark:bg-brand-700 text-gray-900 dark:text-white focus:ring-2 focus:ring-primary-500"
                placeholder={DEMO_HINTS.password}
                required
                disabled={isLoading}
                autoComplete="current-password"
              />
            </div>
            <Button onClick={handleLogin} disabled={isLoading} block>
              {isLoading ? 'Caricamento…' : 'Entra'}
            </Button>
          </form>
        </SectionContainer>
      </main>
    </AnimatedPage>
  );
};

export default Login;