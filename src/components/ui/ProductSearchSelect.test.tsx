// D31: scelta del prodotto con ricerca lato server, debounce e stato di caricamento.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, act, cleanup } from '@testing-library/react';

vi.mock('../../repositories/productRepository', () => ({
  listProductsFromBackend: vi.fn(),
  getProductFromBackend: vi.fn(),
}));

import { getProductFromBackend, listProductsFromBackend } from '../../repositories/productRepository';
import { ProductSearchSelect, PRODUCT_SEARCH_DEBOUNCE_MS, PRODUCT_SEARCH_LIMIT } from './ProductSearchSelect';

const list = vi.mocked(listProductsFromBackend);
const getOne = vi.mocked(getProductFromBackend);
const product = (id: number, name: string) => ({ id, name, defaultUnit: 'kg' });

beforeEach(() => {
  vi.useFakeTimers();
  list.mockReset();
  getOne.mockReset();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

/** Fa scorrere il debounce e lascia risolvere le promesse. */
async function flush(ms = PRODUCT_SEARCH_DEBOUNCE_MS) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

describe('ProductSearchSelect', () => {
  it('debounce: una sola richiesta al server con l\'ultimo testo, limite 20, poi i risultati', async () => {
    list.mockResolvedValue([product(3812, 'Zucchero di canna')]);
    const onChange = vi.fn();
    render(<ProductSearchSelect label="Prodotto" value={null} onChange={onChange} />);
    const input = screen.getByLabelText('Prodotto');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'zu' } });
    fireEvent.change(input, { target: { value: 'zucc' } });
    expect(screen.getByRole('status')).toHaveTextContent('Ricerca…');
    await flush();
    expect(list).toHaveBeenCalledTimes(1);
    expect(list).toHaveBeenCalledWith({ search: 'zucc', limit: PRODUCT_SEARCH_LIMIT });
    fireEvent.click(screen.getByRole('button', { name: /Zucchero di canna/ }));
    expect(onChange).toHaveBeenCalledWith({ id: 3812, name: 'Zucchero di canna', defaultUnit: 'kg' });
  });

  it('ignora la risposta di una ricerca superata', async () => {
    let resolveSlow: (v: unknown) => void = () => undefined;
    list
      .mockImplementationOnce(() => new Promise((r) => { resolveSlow = r; }) as never)
      .mockResolvedValueOnce([product(2, 'Burro')]);
    render(<ProductSearchSelect label="Prodotto" value={null} onChange={vi.fn()} />);
    const input = screen.getByLabelText('Prodotto');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'b' } });
    await flush();
    fireEvent.change(input, { target: { value: 'bu' } });
    await flush();
    await act(async () => {
      resolveSlow([product(1, 'Biscotti vecchi')]);
    });
    expect(screen.getByRole('button', { name: /Burro/ })).toBeInTheDocument();
    expect(screen.queryByText(/Biscotti vecchi/)).toBeNull();
  });

  it('nessun risultato, errore 401 e avviso quando i risultati sono troncati', async () => {
    list.mockResolvedValueOnce([]);
    render(<ProductSearchSelect label="Prodotto" value={null} onChange={vi.fn()} />);
    const input = screen.getByLabelText('Prodotto');
    fireEvent.focus(input);
    await flush();
    expect(screen.getByText('Nessun prodotto trovato.')).toBeInTheDocument();
    list.mockRejectedValueOnce(Object.assign(new Error('401'), { response: { status: 401 } }));
    fireEvent.change(input, { target: { value: 'x' } });
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('Sessione scaduta');
    list.mockResolvedValueOnce(Array.from({ length: PRODUCT_SEARCH_LIMIT }, (_, i) => product(i + 1, `P${i}`)));
    fireEvent.change(input, { target: { value: 'p' } });
    await flush();
    expect(screen.getByText(/scrivi di più per restringere/)).toBeInTheDocument();
  });

  it('ricerca non riuscita (429): non dice "nessun prodotto" e "Riprova" ripete la ricerca (D57)', async () => {
    list.mockRejectedValueOnce(Object.assign(new Error('429'), { response: { status: 429, data: '<html></html>' } }));
    render(<ProductSearchSelect label="Prodotto" value={null} onChange={vi.fn()} />);
    const input = screen.getByLabelText('Prodotto');
    fireEvent.focus(input);
    fireEvent.change(input, { target: { value: 'burro' } });
    await flush();
    expect(screen.getByRole('alert')).toHaveTextContent('Troppe richieste in poco tempo: attendi qualche secondo e riprova.');
    expect(screen.queryByText('Nessun prodotto trovato.')).toBeNull();
    list.mockResolvedValueOnce([product(2, 'Burro')]);
    const retry = screen.getByRole('button', { name: 'Riprova' });
    // Senza preventDefault il campo perde il fuoco e l'elenco si chiude prima del tocco.
    expect(fireEvent.mouseDown(retry)).toBe(false);
    fireEvent.click(retry);
    await flush();
    expect(list).toHaveBeenLastCalledWith({ search: 'burro', limit: PRODUCT_SEARCH_LIMIT });
    expect(screen.getByRole('button', { name: /Burro/ })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('valore scelto: nome dal server se non noto, pulsante per togliere la scelta', async () => {
    getOne.mockResolvedValue({ id: 3790, name: 'Prodotto oltre la riga 50', defaultUnit: 'kg' } as never);
    const onChange = vi.fn();
    render(<ProductSearchSelect label="Filtro" value={3790} clearLabel="Tutti" onChange={onChange} testId="f" />);
    await flush(0);
    expect(getOne).toHaveBeenCalledWith(3790);
    expect(screen.getByTestId('f-selected')).toHaveTextContent('Prodotto oltre la riga 50');
    fireEvent.click(screen.getByRole('button', { name: 'Tutti' }));
    expect(onChange).toHaveBeenCalledWith(null);
    expect(list).not.toHaveBeenCalled();
  });

  it('Invio nel campo di ricerca non invia il modulo; il testo digitato arriva a onQueryChange', async () => {
    list.mockResolvedValue([product(1, 'Farina 00')]);
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const onQueryChange = vi.fn();
    render(
      <form onSubmit={onSubmit}>
        <ProductSearchSelect label="Prodotto" value={null} onChange={vi.fn()} onQueryChange={onQueryChange} invalid />
        <button type="submit">Salva</button>
      </form>,
    );
    const input = screen.getByLabelText('Prodotto');
    fireEvent.change(input, { target: { value: 'Cozze' } });
    expect(onQueryChange).toHaveBeenLastCalledWith('Cozze');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    // fireEvent restituisce false quando il gestore chiama preventDefault (nessun invio implicito).
    expect(fireEvent.keyDown(input, { key: 'Enter' })).toBe(false);
    expect(fireEvent.keyDown(input, { key: 'a' })).toBe(true);
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
