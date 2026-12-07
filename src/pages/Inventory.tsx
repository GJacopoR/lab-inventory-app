import React from 'react';
import { Link } from 'react-router-dom';
import { InventoryTable } from '../components/ui/InventoryTable';
import { AnimatedPage } from '../components/ui/PageHeader';

/**
 * Inventario – sola lettura dal backend (PR-6, audit D06).
 * La giacenza è quella del ledger dei movimenti in PostgreSQL. Lotti e carichi si
 * registrano da Documenti (create-lots) e da Movimenti: qui non ci sono azioni di scrittura.
 */
const Inventory: React.FC = () => (
  <AnimatedPage>
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-gray-900 dark:text-white">Inventario</h1>
        <p className="text-sm text-gray-600 dark:text-gray-400 mt-1">
          Giacenza dal server (entrate meno uscite). Per caricare merce usa{' '}
          <Link to="/documents" className="text-primary-600 dark:text-primary-400 hover:underline">Documenti</Link>
          {' '}o{' '}
          <Link to="/movements" className="text-primary-600 dark:text-primary-400 hover:underline">Movimenti</Link>.
        </p>
      </div>

      <div className="bg-white dark:bg-brand-800 rounded-xl shadow-sm border border-gray-200 dark:border-brand-700 p-6">
        <InventoryTable />
      </div>
    </div>
  </AnimatedPage>
);

export default Inventory;
