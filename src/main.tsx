import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import App from './App';
import './index.css';
import { initDb } from './repositories/db';

// Vite provides BASE_URL at runtime for correct routing in both dev and production
const basename = import.meta.env.BASE_URL;

// Initialize IndexedDB in background (non-blocking) for local repositories
// Auth is now server-side via AuthProvider; initDb is only needed for
// Inventory, Recipes, Documents and other local data operations.
initDb().catch(err => {
  console.error('IndexedDB initialization failed:', err);
  // App continues to work for auth; local features may be limited
});

const root = ReactDOM.createRoot(
  document.getElementById('root') as HTMLElement
);

root.render(
  <React.StrictMode>
    <BrowserRouter basename={basename}>
      <App />
    </BrowserRouter>
  </React.StrictMode>
);
