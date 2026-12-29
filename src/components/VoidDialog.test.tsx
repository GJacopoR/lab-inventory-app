// D67: finestra di annullamento di un movimento o di una preparazione.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { VoidDialog } from './VoidDialog';

const httpError = (status: number, detail?: unknown) =>
  Object.assign(new Error(`HTTP ${status}`), { response: { status, data: { detail } } });

const onConfirm = vi.fn<[string], Promise<void>>();
const onClose = vi.fn<[boolean], void>();

const open = (what: 'movimento' | 'preparazione' = 'movimento') =>
  render(
    <VoidDialog
      what={what}
      summary={[['Prodotto', 'Farina 00'], ['Quantità', '+50 kg'], ['Lotto', 'L-77'], ['Data', '29/12/2026, 09:05']]}
      onConfirm={onConfirm}
      onClose={onClose}
    />,
  );
const reason = () => screen.getByLabelText('Motivo *') as HTMLTextAreaElement;
const write = (text: string) => fireEvent.change(reason(), { target: { value: text } });
const send = () => fireEvent.submit(screen.getByTestId('void-dialog'));
const setOnline = (value: boolean) =>
  Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => value });

beforeEach(() => {
  onConfirm.mockReset().mockResolvedValue(undefined);
  onClose.mockReset();
});
afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'onLine');
});

describe('VoidDialog', () => {
  it('mostra che cosa si annulla e che cosa succede; campo da 16 px, pulsanti da 44 px', () => {
    open();
    const dialog = screen.getByTestId('void-dialog');
    for (const text of ['Farina 00', '+50 kg', 'L-77', '29/12/2026, 09:05', "resta nell'elenco", 'la giacenza viene ricalcolata']) {
      expect(dialog).toHaveTextContent(text);
    }
    expect(reason()).toHaveClass('text-base');
    expect(reason()).toHaveAttribute('maxlength', '500');
    for (const name of ['Annulla movimento', 'Non annullare']) {
      expect(screen.getByRole('button', { name })).toHaveClass('h-11');
    }
  });

  it.each(['', '  a  ', '   '])('motivo "%s": richiesto, nulla viene inviato', async (text) => {
    open();
    write(text);
    send();
    expect(await screen.findByTestId('void-error')).toHaveTextContent('Scrivi il motivo');
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it('invia il motivo senza spazi ai bordi', async () => {
    open();
    write('  quantità sbagliata ');
    send();
    await waitFor(() => expect(onConfirm).toHaveBeenCalledWith('quantità sbagliata'));
    expect(screen.queryByTestId('void-error')).toBeNull();
  });

  it('rifiuto del server: il messaggio è nella finestra, il motivo resta, chiudendo si rilegge l\'elenco', async () => {
    onConfirm.mockRejectedValue(httpError(409, {
      code: 'insufficient_stock', message: 'Impossibile annullare il carico: questa merce è già stata usata.', available: 4, requested: 10,
    }));
    open();
    write('carico doppio');
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('questa merce è già stata usata');
    expect(reason()).toHaveValue('carico doppio');
    expect(screen.getByRole('button', { name: 'Annulla movimento' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Non annullare' }));
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('chiusa senza tentativi: nulla da rileggere', () => {
    open();
    fireEvent.click(screen.getByRole('button', { name: 'Non annullare' }));
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it.each([
    ['nessuna risposta', new Error('Network Error')],
    ['504 del proxy', httpError(504)],
    ['errore 500', httpError(500)],
  ])('%s: dice che potrebbe essere già annullato', async (_, error) => {
    onConfirm.mockRejectedValue(error);
    open();
    write('carico doppio');
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('Il movimento potrebbe essere già annullato');
    expect(document.body.textContent).not.toContain('Network Error');
    // Anche se intanto il telefono è uscito dalla rete, "non annullato" non è più certo.
    setOnline(false);
    send();
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Il telefono non è in rete.'));
    expect(screen.getByRole('alert')).toHaveTextContent('potrebbe essere già annullato');
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('telefono già fuori rete: non parte nulla e il messaggio è certo', async () => {
    setOnline(false);
    open('preparazione');
    write('etichetta errata');
    send();
    expect(await screen.findByRole('alert')).toHaveTextContent('preparazione non annullata');
    expect(onConfirm).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Non annullare' }));
    expect(onClose).toHaveBeenCalledWith(false);
  });

  it('doppio tocco: un solo invio; durante l\'invio la finestra non si chiude', async () => {
    let answer: () => void = () => undefined;
    onConfirm.mockImplementation(() => new Promise((resolve) => { answer = () => resolve(); }));
    open();
    write('carico doppio');
    act(() => {
      send();
      send();
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: 'Annullamento…' })).toBeDisabled();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Chiudi' }));
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => answer());
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
