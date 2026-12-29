// D69: voce "Tracciabilità" del menu, per ogni ruolo, e menu del telefono che scorre se non ci sta.
import { beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

const caps = vi.hoisted(() => ({ canAccessSettings: false }));
vi.mock('../../auth/AuthContext', () => ({
  useAuth: () => ({ user: { username: 'anna' }, logout: vi.fn(), logoutAll: vi.fn(), isLoading: false, isOffline: false }),
  useCapabilities: () => caps,
}));
vi.mock('./UpdatePrompt', () => ({ UpdatePrompt: () => null }));

import { AuthenticatedShell } from './AuthenticatedShell';

beforeEach(() => {
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => undefined });
});

const phoneMenu = () => {
  render(
    <MemoryRouter initialEntries={['/labels']}>
      <Routes>
        <Route element={<AuthenticatedShell />}>
          <Route path="/labels" element={<p>Pagina etichette</p>} />
          <Route path="/traceability" element={<p>Pagina tracciabilità</p>} />
        </Route>
      </Routes>
    </MemoryRouter>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Menu' }));
  return screen.getAllByRole('navigation')[0];
};

describe('Menu', () => {
  it.each([false, true])('«Tracciabilità» dopo «Etichette» (amministratore: %s); il tocco la apre e chiude il menu', (admin) => {
    caps.canAccessSettings = admin;
    const menu = phoneMenu();
    const labels = within(menu).getAllByRole('link').map((a) => a.lastElementChild!.textContent);
    expect(labels.slice(5)).toEqual(['Etichette', 'Tracciabilità', ...(admin ? ['Impostazioni', 'Migrazione dati'] : [])]);
    expect(menu).toHaveClass('overflow-y-auto', 'max-h-[calc(100dvh-4rem)]');
    fireEvent.click(within(menu).getByRole('link', { name: /Tracciabilità/ }));
    expect(screen.getByText('Pagina tracciabilità')).toBeInTheDocument();
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });
});
