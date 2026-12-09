import React, { createContext, useContext, ReactNode } from 'react';
import { useAuth as useAuthHook, UseAuthReturn, hasCapability } from '../hooks/useAuth';

/** Capability definitions (kept for backward compatibility) */
export interface Capabilities {
  /** Can read any page except Settings */
  canRead: boolean;
  /** Can create entities */
  canCreate: boolean;
  /** Can modify entities */
  canEdit: boolean;
  /** Can delete entities */
  canDelete: boolean;
  /** Can access Settings page */
  canAccessSettings: boolean;
  /** Can print labels */
  canPrintLabels: boolean;
}

/** Convert string[] capabilities to Capabilities object */
function capabilitiesArrayToObject(caps: string[] | undefined): Capabilities {
  const capSet = new Set((caps ?? []).map((c) => c.toLowerCase()));
  return {
    canRead: capSet.has('canread'),
    canCreate: capSet.has('cancreate'),
    canEdit: capSet.has('canedit'),
    canDelete: capSet.has('candelete'),
    canAccessSettings: capSet.has('canaccesssettings'),
    canPrintLabels: capSet.has('canprintlabels'),
  };
}

interface AuthContextProps extends Omit<UseAuthReturn, 'capabilities'> {
  /** Current user's capabilities as object for backward compatibility */
  capabilities: Capabilities;
  /** Current user's role (derived from user) */
  role: 'lettura' | 'operatore' | 'admin' | null;
  /** True if user is authenticated */
  isAuthenticated: boolean;
  /** Logout all sessions for current user */
  logoutAll: () => Promise<void>;
}

const AuthContext = createContext<AuthContextProps | undefined>(undefined);

export const AuthProvider: React.FC<{ children: ReactNode }> = ({ children }) => {
  const auth = useAuthHook();

  // During initial load (including page reload), wait for /auth/me to resolve
  // before rendering the app. This prevents ProtectedRoute from redirecting
  // to login prematurely while the session is being restored from the refresh
  // token cookie. Once fetchMe() settles, children render with the correct user.
  if (auth.isLoading) {
    // Non una pagina bianca (D14): la verifica dura al massimo ME_TIMEOUT_MS (10 s).
    return (
      <div className="min-h-screen flex items-center justify-center" role="status" data-testid="auth-loading">
        <div className="flex items-center gap-3 text-gray-700 dark:text-gray-300">
          <div className="animate-spin rounded-full h-5 w-5 border-2 border-primary-600 border-t-transparent" aria-hidden="true" />
          <span>Verifica della sessione…</span>
        </div>
      </div>
    );
  }

  const capabilitiesObj = capabilitiesArrayToObject(auth.capabilities);

  const role = auth.user?.role ?? null;

  const value: AuthContextProps = {
    ...auth,
    capabilities: capabilitiesObj,
    role,
    isAuthenticated: !!auth.user,
  };

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
};

export const useAuth = () => {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within AuthProvider');
  }
  return ctx;
};

/** Hook for role-based access control (backward compatible) */
export const useCapabilities = () => {
  const { capabilities } = useAuth();
  return capabilities;
};

/** Re-export hasCapability for components that need it */
export { hasCapability };