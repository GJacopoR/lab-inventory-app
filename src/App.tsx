/**
 * Minimal polished entry screen.
 * Shows the application title and a short subtitle confirming the shell works.
 * All text is Italian‑friendly as requested.
 */
import { Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider } from './auth/AuthContext';
import Login from './pages/Login';
import Dashboard from './pages/Dashboard';
import Inventory from './pages/Inventory';
import MovementsPage from './pages/Movements';
import Catalog from './pages/Catalog';
import Recipes from './pages/Recipes';
import Documents from './pages/Documents';
import Labels from './pages/Labels';
import Traceability from './pages/Traceability';
import RecipeDetail from './pages/RecipeDetail';
import Settings from './pages/Settings';
import MigrationPage from './pages/MigrationPage';
import ProtectedRoute from './components/ProtectedRoute';
import { AuthenticatedShell } from './components/ui/AuthenticatedShell';
import { useAuth } from './auth/AuthContext';

/**
 * Root component – sets up auth provider and routing.
 */
const PublicRoute: React.FC = () => {
  // Nessun log dell'utente in console (email e dati personali).
  const { isAuthenticated } = useAuth();
  return isAuthenticated ? <Navigate to="/dashboard" replace /> : <Login />;
};

const App: React.FC = () => (
  <AuthProvider>
    <Routes>
      {/* Public login route */}
      <Route path="/" element={<PublicRoute />} />

      {/* Protected layout – all inner routes share AuthenticatedShell */}
      <Route element={<ProtectedRoute />}>
        <Route element={<AuthenticatedShell />}>
          <Route path="/dashboard" element={<Dashboard />} />
          <Route path="/inventory" element={<Inventory />} />
          <Route path="/movements" element={<MovementsPage />} />
          <Route path="/catalog" element={<Catalog />} />
          <Route path="/recipes" element={<Recipes />} />
          <Route path="/recipes/:id" element={<RecipeDetail />} />
          <Route path="/documents" element={<Documents />} />
          <Route path="/labels" element={<Labels />} />
          <Route path="/traceability" element={<Traceability />} />
          <Route path="/settings" element={<Settings />} />
          <Route path="/migration" element={<MigrationPage />} />
        </Route>
      </Route>

      {/* Catch‑all fallback */}
      <Route path="*" element={<Navigate to="/" replace />} />
    </Routes>
  </AuthProvider>
);

export default App;
