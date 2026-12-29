// D50: quantità con la virgola in ricette e preparazioni; un campo svuotato non prepara la resa intera.
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({
    canRead: true, canCreate: true, canEdit: true, canDelete: false, canAccessSettings: false, canPrintLabels: true,
  })),
}));
vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/recipeBackendRepository')>()),
  listRecipesBackend: vi.fn(async () => []),
  getRecipeBackend: vi.fn(),
  createRecipeBackend: vi.fn(),
  listPreparationsBackend: vi.fn(),
  createPreparationBackend: vi.fn(),
}));
vi.mock('../repositories/traceabilityRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/traceabilityRepository')>()),
  usableLotsBackend: vi.fn(async () => new Map()),
}));
vi.mock('../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(async () => [{ id: 11, name: 'Farina 00', defaultUnit: 'kg' }]),
}));

import fixture from '../test/fixtures/backendPreparation.json';
import * as repo from '../repositories/recipeBackendRepository';
import Recipes from './Recipes';
import RecipeDetail from './RecipeDetail';
import { settled } from '../test/settled';
import Labels from './Labels';

const recipe = (id: number, expectedYield: number) => ({
  id, name: `Pane ${id}`, expectedYield, yieldUnit: 'kg', ingredientCount: 1, preparationCount: 0,
  ingredients: [{ id: 1, productId: 11, productName: 'Farina 00', quantity: 3, unit: 'kg', availableQuantity: 7, productUnit: 'kg',
    allergens: [], mayContain: [], allergensVerified: true }],
});
/** Preparazione già creata da mezzo chilo, nella forma del server. */
const halfKilo = () => {
  const view = repo.mapPreparation(fixture);
  return { ...view, label: { ...view.label, producedQuantity: 0.5 } };
};

beforeEach(() => {
  vi.mocked(repo.createRecipeBackend).mockReset().mockResolvedValue({} as any);
  vi.mocked(repo.createPreparationBackend).mockReset().mockResolvedValue(halfKilo());
  vi.mocked(repo.getRecipeBackend).mockReset().mockImplementation(async (id) => recipe(id, id === 7 ? 2.5 : 4));
  vi.mocked(repo.listPreparationsBackend).mockReset().mockResolvedValue([]);
});

describe('Nuova ricetta', () => {
  it('resa 1,5 e ingrediente 0,5: il modulo è valido e la ricetta parte con i decimali', async () => {
    render(<MemoryRouter><Recipes /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
    fireEvent.change(screen.getByText('Nome').parentElement!.querySelector('input')!, { target: { value: 'Pane' } });
    fireEvent.change(screen.getByLabelText('Resa prevista'), { target: { value: '1,5' } });
    fireEvent.change(screen.getByDisplayValue('Unità'), { target: { value: 'kg' } });
    fireEvent.click(screen.getByRole('button', { name: 'Aggiungi' }));
    fireEvent.change(screen.getByLabelText('Prodotto ingrediente 1'), { target: { value: 'Far' } });
    fireEvent.click(await screen.findByRole('button', { name: /Farina 00/ }));
    fireEvent.change(screen.getByLabelText('Quantità ingrediente 1'), { target: { value: '0,5' } });
    const form = screen.getByRole('button', { name: 'Crea' }).closest('form')!;
    expect(form.checkValidity()).toBe(true);
    fireEvent.submit(form);
    await waitFor(() => expect(repo.createRecipeBackend).toHaveBeenCalledTimes(1));
    expect(vi.mocked(repo.createRecipeBackend).mock.calls[0][0]).toMatchObject({
      expectedYield: 1.5, ingredients: [{ productId: 11, quantity: 0.5, unit: 'kg' }],
    });
  });

  it('resa cancellata: il salvataggio è bloccato, non riparte dal numero di prima', async () => {
    render(<MemoryRouter><Recipes /></MemoryRouter>);
    fireEvent.click(await screen.findByRole('button', { name: 'Nuova ricetta' }));
    fireEvent.change(screen.getByLabelText('Resa prevista'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Resa prevista'), { target: { value: '' } });
    fireEvent.submit(screen.getByRole('button', { name: 'Crea' }).closest('form')!);
    expect(await screen.findByTestId('recipe-form-errors')).toHaveTextContent('La resa prevista deve essere maggiore di 0.');
    expect(repo.createRecipeBackend).not.toHaveBeenCalled();
  });
});

describe('Preparazione', () => {
  let goTo: (path: string) => void = () => undefined;
  const Nav = () => {
    goTo = useNavigate();
    return null;
  };
  const openPreparation = async () => {
    render(
      <MemoryRouter initialEntries={['/recipes/7']}>
        <Nav />
        <Routes>
          <Route path="/recipes/:id" element={<RecipeDetail />} />
          <Route path="/labels" element={<p>pagina etichette</p>} />
        </Routes>
      </MemoryRouter>,
    );
    fireEvent.click(await screen.findByRole('button', { name: 'Prepara e stampa etichetta' }));
    return screen.getByLabelText('Quantità preparata');
  };
  /** Invia il modulo; se la domanda sui lotti mancanti compare (D69), prepara lo stesso. */
  const submit = async () => {
    fireEvent.submit(screen.getByRole('button', { name: 'Prepara etichetta' }).closest('form')!);
    const anyway = screen.queryByRole('button', { name: 'Prepara lo stesso' });
    if (!anyway) return;
    await settled();
    fireEvent.click(anyway);
  };

  it('parte dalla resa; svuotata resta vuota e viene rifiutata, poi 0,5 si prepara', async () => {
    const quantity = await openPreparation();
    expect(quantity).toHaveValue('2,5');
    fireEvent.change(quantity, { target: { value: '' } });
    expect(quantity).toHaveValue('');
    await submit();
    expect(await screen.findByTestId('prep-quantity-error')).toHaveTextContent('La quantità preparata deve essere maggiore di 0.');
    expect(repo.createPreparationBackend).not.toHaveBeenCalled();

    fireEvent.change(quantity, { target: { value: '0,5' } });
    expect(screen.queryByTestId('prep-quantity-error')).toBeNull();
    await submit();
    expect(await screen.findByText('pagina etichette')).toBeInTheDocument();
    expect(vi.mocked(repo.createPreparationBackend).mock.calls[0]).toEqual([7, expect.objectContaining({ producedQuantity: 0.5 })]);
  });

  it('chiusa dopo il rifiuto e riaperta: ripropone la resa senza avviso; una quantità scritta invece resta', async () => {
    const reopen = () => {
      fireEvent.click(screen.getByRole('button', { name: 'Annulla' }));
      fireEvent.click(screen.getByRole('button', { name: 'Prepara e stampa etichetta' }));
      return screen.getByLabelText('Quantità preparata');
    };
    fireEvent.change(await openPreparation(), { target: { value: '' } });
    await submit();
    expect(await screen.findByTestId('prep-quantity-error')).toBeInTheDocument();
    const reopened = reopen();
    expect(reopened).toHaveValue('2,5');
    expect(screen.queryByTestId('prep-quantity-error')).toBeNull();
    // Svuotata di nuovo: con la finestra aperta non si riempie da sola e l'avviso aspetta l'invio.
    fireEvent.change(reopened, { target: { value: '' } });
    expect(reopened).toHaveValue('');
    expect(screen.queryByTestId('prep-quantity-error')).toBeNull();
    fireEvent.change(reopened, { target: { value: '0,75' } });
    expect(reopen()).toHaveValue('0,75');
  });

  it('un\'altra ricetta riparte dalla sua resa', async () => {
    fireEvent.change(await openPreparation(), { target: { value: '9' } });
    goTo('/recipes/8');
    await waitFor(() => expect(screen.getByLabelText('Quantità preparata')).toHaveValue('4'));
  });

  it('elenco delle preparazioni della ricetta: 0,5 kg', async () => {
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([halfKilo()]);
    await openPreparation();
    expect(await screen.findByText('0,5 kg')).toBeInTheDocument();
  });

  it('Etichette: 0,5 kg in archivio, in anteprima e in stampa', async () => {
    vi.mocked(repo.listPreparationsBackend).mockResolvedValue([halfKilo()]);
    render(<MemoryRouter initialEntries={['/labels']}><Labels /></MemoryRouter>);
    fireEvent.click(await screen.findByText(/^0,5 kg •/));
    expect(await screen.findAllByText('Quantità netta: 0,5 kg')).toHaveLength(2);
  });
});
