// Finestra Allergeni: dopo un caricamento fallito "Salva" azzerava allergeni e tracce del prodotto.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/recipeBackendRepository')>()),
  getProductLabelBackend: vi.fn(),
  updateProductLabelBackend: vi.fn(),
}));

import * as repo from '../repositories/recipeBackendRepository';
import { ProductLabelModal } from './ProductLabelModal';

const latte = { id: 7, name: 'Latte', labelName: '', allergens: ['milk' as const], mayContain: ['nuts' as const] };
const networkError = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });

beforeEach(() => {
  vi.mocked(repo.getProductLabelBackend).mockReset();
  vi.mocked(repo.updateProductLabelBackend).mockReset().mockResolvedValue(latte);
});
afterEach(() => cleanup());

describe('ProductLabelModal', () => {
  it('caricamento fallito: nessun modulo e nessun "Salva"; "Riprova" ricarica i dati veri', async () => {
    vi.mocked(repo.getProductLabelBackend).mockRejectedValueOnce(networkError).mockResolvedValueOnce(latte);
    const onSaved = vi.fn();
    render(<ProductLabelModal productId={7} onClose={() => undefined} onSaved={onSaved} />);

    expect((await screen.findByTestId('product-label-load-error')).textContent).toContain('Gli allergeni non sono stati modificati');
    expect(screen.queryByRole('button', { name: 'Salva' })).toBeNull();
    expect(document.querySelector('form')).toBeNull();
    expect(repo.updateProductLabelBackend).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Riprova' }));
    const milk = await screen.findByLabelText('Contiene Latte');
    expect((milk as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Può contenere Frutta a guscio') as HTMLInputElement).checked).toBe(true);

    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(repo.updateProductLabelBackend).toHaveBeenCalledWith(7, { labelName: '', allergens: ['milk'], mayContain: ['nuts'] });
  });

  it('salvataggio fallito: il modulo resta con le scelte fatte e l\'errore è visibile', async () => {
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue(latte);
    vi.mocked(repo.updateProductLabelBackend).mockRejectedValueOnce(networkError);
    render(<ProductLabelModal productId={7} onClose={() => undefined} onSaved={() => undefined} />);
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(screen.getByRole('button', { name: 'Salva' }));
    await screen.findByRole('alert');
    expect((screen.getByLabelText('Contiene Uova') as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText('Contiene Latte') as HTMLInputElement).checked).toBe(true);
  });
});
