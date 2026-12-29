// D43: data di produzione visibile e modificabile nel modulo "Prepara etichetta", con la scadenza.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { MemoryRouter, Route, Routes } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({
    canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true,
  })),
}));

vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../repositories/recipeBackendRepository')>();
  return {
    ...actual,
    listRecipesBackend: vi.fn(async () => []),
    getRecipeBackend: vi.fn(),
    listPreparationsBackend: vi.fn(async () => []),
    createPreparationBackend: vi.fn(),
  };
});

vi.mock('../repositories/traceabilityRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/traceabilityRepository')>()),
  usableLotsBackend: vi.fn(async () => new Map()),
}));

// Finestra degli allergeni ridotta alla conferma: qui conta il modulo che si riapre dopo.
vi.mock('../components/ProductLabelModal', () => ({
  ProductLabelModal: ({ onSaved }: { onSaved: () => void }) => <button onClick={onSaved}>Conferma allergeni</button>,
}));

import * as repo from '../repositories/recipeBackendRepository';
import fixture from '../test/fixtures/backendPreparation.json';
import RecipeDetail from './RecipeDetail';
import { settled } from '../test/settled';

const DATE_FIELD = 'Data di produzione';
const create = vi.mocked(repo.createPreparationBackend);

/** Ora locale del telefono (mese da 1). */
const setClock = (y: number, m: number, d: number, h = 12, min = 0) => vi.setSystemTime(new Date(y, m - 1, d, h, min));

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  setClock(2026, 12, 27);
  vi.mocked(repo.getRecipeBackend).mockResolvedValue({
    id: 7, name: 'Pane', expectedYield: 5, yieldUnit: 'kg', ingredientCount: 1, preparationCount: 0,
    ingredients: [{ id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg', availableQuantity: 7, productUnit: 'kg',
      allergens: [], mayContain: [], allergensVerified: true }],
  });
  create.mockReset().mockResolvedValue(repo.mapPreparation(fixture));
});

afterEach(() => {
  vi.useRealTimers();
});

const openForm = async () => {
  fireEvent.click(await screen.findByRole('button', { name: 'Prepara e stampa etichetta' }));
  return screen.getByLabelText(DATE_FIELD) as HTMLInputElement;
};

const renderPage = () =>
  render(
    <MemoryRouter initialEntries={['/recipes/7']}>
      <Routes>
        <Route path="/recipes/:id" element={<RecipeDetail />} />
        <Route path="/labels" element={<p>Pagina etichette</p>} />
      </Routes>
    </MemoryRouter>,
  );

const setDate = (value: string) => fireEvent.change(screen.getByLabelText(DATE_FIELD), { target: { value } });
const setShelfLife = (value: string) => fireEvent.change(screen.getByDisplayValue('7 giorni'), { target: { value } });
const form = () => screen.getByRole('button', { name: 'Prepara etichetta' }).closest('form')!;
/** Invia il modulo; se la domanda sui lotti mancanti compare (D69), prepara lo stesso. */
const submit = async () => {
  fireEvent.submit(form());
  const anyway = screen.queryByRole('button', { name: 'Prepara lo stesso' });
  if (!anyway) return;
  await settled();
  fireEvent.click(anyway);
};
const expiry = () => screen.getByTestId('prep-expiry');

describe('Data di produzione nel modulo di preparazione (D43)', () => {
  it('parte da oggi, mostra la scadenza e invia la data mostrata', async () => {
    renderPage();
    const field = await openForm();
    expect(field).toHaveValue('2026-12-27');
    expect(field).toHaveAttribute('max', '2026-12-27');
    expect(expiry()).toHaveTextContent('Scadenza: 03/01/2027');
    await submit();
    expect(await screen.findByText('Pagina etichette')).toBeInTheDocument();
    expect(create).toHaveBeenCalledWith(7, expect.objectContaining({ producedAt: '2026-12-27', shelfLifePreset: '7_days' }));
  });

  it('la scadenza segue data e durata: etichetta fatta il giorno dopo la produzione', async () => {
    renderPage();
    await openForm();
    setDate('2026-12-26');
    expect(expiry()).toHaveTextContent('Scadenza: 02/01/2027');
    setShelfLife('3_days');
    expect(expiry()).toHaveTextContent('Scadenza: 29/12/2026');
    await submit();
    await waitFor(() => expect(create).toHaveBeenCalledWith(7, expect.objectContaining({ producedAt: '2026-12-26' })));
  });

  it('pagina aperta ieri: il modulo aperto poco dopo la mezzanotte propone il giorno nuovo', async () => {
    setClock(2026, 12, 26, 18);
    renderPage();
    expect(await openForm()).toHaveValue('2026-12-26');
    setDate('2026-12-24');
    fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));

    setClock(2026, 12, 27, 0, 30);
    const field = await openForm();
    expect(field).toHaveValue('2026-12-27');
    expect(field).toHaveAttribute('max', '2026-12-27');
    expect(expiry()).toHaveTextContent('Scadenza: 03/01/2027');
  });

  it.each([
    ['2026-12-28', 'La data di produzione non può essere nel futuro.'],
    ['2024-12-27', "La data di produzione è di oltre un anno fa: controlla l'anno."],
    ['', 'Indica la data di produzione.'],
  ])('data «%s»: messaggio, nessuna scadenza, nessun invio', async (value, message) => {
    renderPage();
    const field = await openForm();
    setDate(value);
    expect(field).toHaveAccessibleDescription(message);
    expect(screen.queryByTestId('prep-expiry')).toBeNull();
    await submit();
    expect(create).not.toHaveBeenCalled();
    // Il messaggio compare anche sopra i pulsanti e sparisce quando la data è corretta.
    expect(within(form()).getAllByText(message)).toHaveLength(2);
    setDate('2026-12-27');
    expect(screen.queryByText(message)).toBeNull();
    await submit();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('etichetta già scaduta: segnalata prima della conferma e non inviata; scadenza oggi ammessa', async () => {
    renderPage();
    await openForm();
    setDate('2026-12-19');
    expect(expiry()).toHaveTextContent('Scadenza: 26/12/2026 (già passata)');
    await submit();
    expect(within(form()).getByText(/L'etichetta sarebbe già scaduta/)).toBeInTheDocument();
    expect(create).not.toHaveBeenCalled();
    setDate('2026-12-20');
    expect(expiry()).toHaveTextContent(/^Scadenza: 27\/12\/2026$/);
    await submit();
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  });

  it('rifiuto del server (orologio del telefono avanti): il messaggio resta nel modulo', async () => {
    create.mockRejectedValue({ response: { status: 422, data: { detail: {
      code: 'production_date_in_future', message: 'La data di produzione (27/12/2026) è nel futuro: oggi è il 26/12/2026.',
    } } } });
    renderPage();
    await openForm();
    await submit();
    await screen.findByRole('button', { name: 'Prepara etichetta' }); // finito "Creazione…"
    expect(within(form()).getByText('Dati non validi: La data di produzione (27/12/2026) è nel futuro: oggi è il 26/12/2026.')).toBeInTheDocument();
    expect(screen.getByLabelText(DATE_FIELD)).toHaveValue('2026-12-27');
  });

  describe('rifiuto per allergeni da verificare: il modulo si chiude e si riapre dopo la conferma', () => {
    const refusedThenVerified = async () => {
      await submit();
      fireEvent.click(await screen.findByRole('button', { name: 'Verifica Farina 00' }));
      fireEvent.click(screen.getByRole('button', { name: 'Conferma allergeni' }));
      await waitFor(() => expect(screen.getByRole('button', { name: 'Prepara e stampa etichetta' })).toBeEnabled());
    };

    beforeEach(() => {
      create.mockRejectedValueOnce({ response: { status: 409, data: { detail: {
        code: 'allergens_unverified', message: 'Allergeni da verificare', products: [{ id: 11, name: 'Farina 00' }],
      } } } });
    });

    it('la data scelta resta, come la durata; dopo "Annulla" si riparte da oggi', async () => {
      renderPage();
      await openForm();
      setDate('2026-12-26');
      setShelfLife('3_days');
      await refusedThenVerified();

      expect(await openForm()).toHaveValue('2026-12-26');
      expect(expiry()).toHaveTextContent('Scadenza: 29/12/2026');
      await settled();
      fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
      expect(await openForm()).toHaveValue('2026-12-27');
    });

    it('con la data di oggi e il modulo riaperto il giorno dopo, propone il giorno nuovo', async () => {
      renderPage();
      await openForm();
      await refusedThenVerified();
      setClock(2026, 12, 28, 8);
      expect(await openForm()).toHaveValue('2026-12-28');
    });
  });
});
