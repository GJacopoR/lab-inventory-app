// Finestra Allergeni: due passi, salva e conferma (D49), e nessun salvataggio dopo un caricamento
// fallito (D45).
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';

vi.mock('../repositories/recipeBackendRepository', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../repositories/recipeBackendRepository')>()),
  getProductLabelBackend: vi.fn(),
  updateProductLabelBackend: vi.fn(),
  confirmProductAllergensBackend: vi.fn(),
}));

import * as repo from '../repositories/recipeBackendRepository';
import { ProductLabelModal } from './ProductLabelModal';

const latte: repo.ProductLabelData = {
  id: 7, name: 'Latte', labelName: '', allergens: ['milk'], mayContain: ['nuts'], verifiedAt: null, verifiedByName: null,
};
const verified = { ...latte, verifiedAt: '2026-12-27T10:00:00Z', verifiedByName: 'anna@example.it' };
const networkError = Object.assign(new Error('Network Error'), { isAxiosError: true, code: 'ERR_NETWORK' });

const onClose = vi.fn();
const onSaved = vi.fn();
const open = () => render(<ProductLabelModal productId={7} onClose={onClose} onSaved={onSaved} />);
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;
// Ultimo: la finestra ha anche una "X" con nome "Chiudi".
const button = (name: string) => screen.queryAllByRole('button', { name }).at(-1) ?? null;

beforeEach(() => {
  onClose.mockReset();
  onSaved.mockReset();
  vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValue(latte);
  // Il server azzera la verifica quando cambiano allergeni o tracce.
  vi.mocked(repo.updateProductLabelBackend).mockReset().mockImplementation(async (_id, d) => ({ ...latte, ...d }));
  vi.mocked(repo.confirmProductAllergensBackend).mockReset().mockResolvedValue(verified);
});
afterEach(() => cleanup());

describe('ProductLabelModal: caricamento e salvataggio', () => {
  it('caricamento fallito: nessun modulo, né "Salva" né conferma; "Riprova" ricarica i dati veri', async () => {
    vi.mocked(repo.getProductLabelBackend).mockReset().mockRejectedValueOnce(networkError).mockResolvedValueOnce(latte);
    open();
    expect((await screen.findByTestId('product-label-load-error')).textContent).toContain('Gli allergeni non sono stati modificati');
    expect(button('Salva')).toBeNull();
    expect(button('Confermo gli allergeni')).toBeNull();
    expect(document.querySelector('form')).toBeNull();

    fireEvent.click(button('Riprova')!);
    await screen.findByLabelText('Contiene Latte');
    expect(box('Contiene Latte').checked).toBe(true);
    expect(box('Può contenere Frutta a guscio').checked).toBe(true);
    expect(repo.updateProductLabelBackend).not.toHaveBeenCalled();
  });

  it('salvataggio fallito: il modulo resta con le scelte fatte e l\'errore è visibile', async () => {
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockRejectedValueOnce(networkError);
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(button('Salva')!);
    await screen.findByText(/Impossibile salvare il prodotto/);
    expect(box('Contiene Uova').checked).toBe(true);
    expect(box('Contiene Latte').checked).toBe(true);
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('ProductLabelModal: conferma degli allergeni (D49)', () => {
  it('da verificare: riepilogo e conferma dell\'elenco visto', async () => {
    open();
    expect((await screen.findByTestId('allergens-state')).textContent).toContain('Allergeni da verificare');
    expect(screen.getByTestId('allergens-confirm').textContent).toContain('Contiene: Latte. Può contenere: Frutta a guscio.');
    expect(screen.queryByLabelText('Non contiene nessuno dei 14 allergeni')).toBeNull();
    fireEvent.click(button('Confermo gli allergeni')!);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(repo.confirmProductAllergensBackend).toHaveBeenCalledWith(7, { allergens: ['milk'], mayContain: ['nuts'], noAllergens: false });
    expect(repo.updateProductLabelBackend).not.toHaveBeenCalled();
  });

  it('senza allergeni: conferma possibile solo con la scelta esplicita', async () => {
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue({ ...latte, name: 'Sale', allergens: [], mayContain: [] });
    open();
    await screen.findByTestId('allergens-confirm');
    expect(button('Confermo gli allergeni')).toBeDisabled();
    fireEvent.click(screen.getByLabelText('Non contiene nessuno dei 14 allergeni'));
    fireEvent.click(button('Confermo gli allergeni')!);
    await waitFor(() => expect(repo.confirmProductAllergensBackend).toHaveBeenCalledWith(7, { allergens: [], mayContain: [], noAllergens: true }));
  });

  it('modifica: prima si salva, poi la finestra resta aperta sulla conferma', async () => {
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    expect(button('Confermo gli allergeni')).toBeNull();
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(screen.getByTestId('allergens-confirm').textContent).toContain('Contiene: Latte, Uova.'));
    expect(onSaved).not.toHaveBeenCalled();
    fireEvent.click(button('Confermo gli allergeni')!);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(repo.confirmProductAllergensBackend).toHaveBeenCalledWith(7, { allergens: ['milk', 'eggs'], mayContain: ['nuts'], noAllergens: false });
  });

  it('chiusa dopo aver salvato ma non confermato: la pagina si aggiorna', async () => {
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(button('Salva')!);
    await screen.findByTestId('allergens-confirm');
    fireEvent.click(button('Chiudi')!);
    expect(onSaved).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('già confermato: chi e quando; modificarlo avvisa che torna da verificare; il solo nome no', async () => {
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue(verified);
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockImplementation(async (_id, d) => ({ ...verified, ...d }));
    open();
    expect((await screen.findByTestId('allergens-state')).textContent).toBe('Allergeni confermati il 27/12/2026 da anna@example.it.');
    expect(button('Confermo gli allergeni')).toBeNull();
    fireEvent.click(box('Contiene Uova'));
    expect(screen.getByRole('note').textContent).toContain('tornano da verificare');
    fireEvent.click(box('Contiene Uova'));
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.change(screen.getByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    expect(screen.queryByRole('note')).toBeNull();
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(repo.updateProductLabelBackend).toHaveBeenCalledWith(7, { labelName: 'latte intero' });
  });

  it('elenco cambiato da un altro dispositivo: conferma rifiutata, si vede quello nuovo', async () => {
    vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValueOnce(latte).mockResolvedValueOnce({ ...latte, allergens: ['milk', 'soybeans'] });
    vi.mocked(repo.confirmProductAllergensBackend).mockReset().mockRejectedValueOnce({
      response: { status: 409, data: { detail: { code: 'allergens_changed', message: 'Gli allergeni del prodotto sono cambiati nel frattempo.' } } },
    });
    open();
    await screen.findByTestId('allergens-confirm');
    fireEvent.click(button('Confermo gli allergeni')!);
    await waitFor(() => expect(screen.getByTestId('allergens-confirm').textContent).toContain('Latte, Soia'));
    expect(screen.getByText(/cambiati nel frattempo/)).toBeTruthy();
    expect(onSaved).not.toHaveBeenCalled();
  });
});

describe('ProductLabelModal: due dispositivi (D58)', () => {
  const conflict = {
    response: { status: 409, data: { detail: { code: 'allergens_changed', message: 'Gli allergeni del prodotto sono cambiati nel frattempo: le modifiche non sono state salvate.' } } },
  };
  /** L'altro dispositivo ha aggiunto la soia e tolto le tracce. */
  const byOther = { ...latte, allergens: ['milk', 'soybeans'] as repo.ProductLabelData['allergens'], mayContain: [] };

  const lostItems = () => [...screen.getByTestId('allergens-conflict').querySelectorAll('li')].map((li) => li.textContent);

  it('salvataggio degli allergeni: parte l\'elenco nuovo con quello visto all\'apertura, senza il nome', async () => {
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(repo.updateProductLabelBackend).toHaveBeenCalledWith(7, {
      allergens: ['milk', 'eggs'], mayContain: ['nuts'], seenAllergens: ['milk'], seenMayContain: ['nuts'],
    }));
  });

  it('elenco cambiato da un altro: si vede quello del server e le modifiche perse, da rifare', async () => {
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockRejectedValueOnce(conflict).mockResolvedValueOnce({ ...byOther, allergens: ['milk', 'eggs', 'soybeans'] });
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(box('Contiene Latte'));
    fireEvent.click(box('Contiene Soia')); // già aggiunta anche dall'altro: non è da rifare
    fireEvent.change(screen.getByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    vi.mocked(repo.getProductLabelBackend).mockResolvedValue(byOther);
    fireEvent.click(button('Salva')!);

    const notice = await screen.findByTestId('allergens-conflict');
    expect(notice.textContent).toContain('Qualcun altro ha cambiato gli allergeni');
    expect(notice.textContent).toContain('Le tue modifiche non sono state salvate');
    expect(lostItems()).toEqual([
      'Contiene Uova: da aggiungere', 'Contiene Latte: da togliere', 'Nome in etichetta: «latte intero»',
    ]);
    expect(box('Contiene Soia').checked).toBe(true);
    expect(box('Contiene Uova').checked).toBe(false);
    expect(box('Contiene Latte').checked).toBe(true);
    expect(box('Può contenere Frutta a guscio').checked).toBe(false);
    expect((screen.getByLabelText('Nome in etichetta') as HTMLInputElement).value).toBe('');
    expect(onSaved).not.toHaveBeenCalled();

    // Rifatta sull'elenco nuovo: il salvataggio parte da ciò che si vede, le altre due restano da rifare.
    fireEvent.click(box('Contiene Uova'));
    expect(screen.getByTestId('allergens-conflict')).toBeTruthy();
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(repo.updateProductLabelBackend).toHaveBeenLastCalledWith(7, {
      allergens: ['milk', 'soybeans', 'eggs'], mayContain: [], seenAllergens: ['milk', 'soybeans'], seenMayContain: [],
    }));
    await waitFor(() => expect(lostItems()).toEqual(['Contiene Latte: da togliere', 'Nome in etichetta: «latte intero»']));
    expect(button('Confermo gli allergeni')).toBeDisabled();

    // Rifatte anche quelle: niente più avviso e si può confermare.
    vi.mocked(repo.updateProductLabelBackend).mockResolvedValueOnce({ ...byOther, labelName: 'latte intero', allergens: ['eggs', 'soybeans'] });
    fireEvent.click(box('Contiene Latte'));
    fireEvent.change(screen.getByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(screen.queryByTestId('allergens-conflict')).toBeNull());
    expect(button('Confermo gli allergeni')).toBeEnabled();
  });

  it('modifica rifiutata: non si conferma finché non si rifà o si dice che non serve', async () => {
    vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValueOnce(latte).mockResolvedValue(byOther);
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockRejectedValueOnce(conflict);
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(button('Salva')!);
    await screen.findByTestId('allergens-conflict');
    expect(lostItems()).toEqual(['Contiene Uova: da aggiungere']);
    // Secondo tocco nello stesso punto: l'elenco senza le uova non si conferma.
    expect(button('Confermo gli allergeni')).toBeDisabled();
    fireEvent.click(button('Confermo gli allergeni')!);
    expect(repo.confirmProductAllergensBackend).not.toHaveBeenCalled();
    expect(button('Chiudi')).toBeEnabled();

    fireEvent.click(button('Non servono più')!);
    expect(screen.queryByTestId('allergens-conflict')).toBeNull();
    fireEvent.click(button('Confermo gli allergeni')!);
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(repo.confirmProductAllergensBackend).toHaveBeenCalledWith(7, { allergens: ['milk', 'soybeans'], mayContain: [], noAllergens: false });
  });

  it('prodotto già confermato dall\'altro: rifatto solo il nome, la finestra resta aperta con l\'allergene da rifare', async () => {
    const confirmed = { ...byOther, verifiedAt: verified.verifiedAt, verifiedByName: 'anna@example.it' };
    vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValueOnce(latte).mockResolvedValue(confirmed);
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockRejectedValueOnce(conflict).mockImplementation(async (_id, d) => ({ ...confirmed, ...d }));
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.change(screen.getByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    fireEvent.click(button('Salva')!);
    await screen.findByTestId('allergens-conflict');
    fireEvent.change(screen.getByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    fireEvent.click(button('Salva')!);
    await waitFor(() => expect(lostItems()).toEqual(['Contiene Uova: da aggiungere']));
    expect(onSaved).not.toHaveBeenCalled();
  });

  it('salvataggio in corso: la finestra non si chiude e il rifiuto si vede', async () => {
    let refuse: (err: unknown) => void = () => {};
    vi.mocked(repo.getProductLabelBackend).mockReset().mockResolvedValueOnce(latte).mockResolvedValue(byOther);
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockReturnValue(new Promise((_, reject) => { refuse = reject; }));
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    fireEvent.click(button('Salva')!);
    expect(button('Annulla')).toBeDisabled();
    fireEvent.click(button('Annulla')!);
    fireEvent.click(button('Chiudi')!); // la "X"
    fireEvent.click(document.querySelector('.bg-black\\/50')!);
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(box('Contiene Soia')).toBeDisabled(); // una spunta messa adesso andrebbe persa

    refuse(conflict);
    await screen.findByTestId('allergens-conflict');
    expect(lostItems()).toEqual(['Contiene Uova: da aggiungere']);
    expect(box('Contiene Soia')).toBeEnabled();
    fireEvent.click(button('Chiudi')!);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('conflitto e rilettura fallita: le scelte restano, l\'errore dice che non è stato salvato nulla', async () => {
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockRejectedValue(conflict);
    open();
    fireEvent.click(await screen.findByLabelText('Contiene Uova'));
    vi.mocked(repo.getProductLabelBackend).mockRejectedValue(networkError);
    fireEvent.click(button('Salva')!);
    expect(await screen.findByText(/le modifiche non sono state salvate/)).toBeTruthy();
    expect(box('Contiene Uova').checked).toBe(true);
    expect(button('Salva')).toBeEnabled();
  });

  it('solo il nome salvato: se gli allergeni sono cambiati lo si dice prima della conferma', async () => {
    vi.mocked(repo.updateProductLabelBackend).mockReset().mockResolvedValue({ ...byOther, labelName: 'latte intero' });
    open();
    fireEvent.change(await screen.findByLabelText('Nome in etichetta'), { target: { value: 'latte intero' } });
    fireEvent.click(button('Salva')!);
    expect((await screen.findByTestId('allergens-conflict')).textContent).toContain('ricontrolla l\'elenco prima di confermare');
    expect(screen.getByTestId('allergens-confirm').textContent).toContain('Contiene: Latte, Soia.');
  });

  it('chiusura senza salvare: la pagina sa se i dati del server si sono visti', async () => {
    open();
    await screen.findByTestId('allergens-state');
    fireEvent.click(button('Chiudi')!);
    expect(onClose).toHaveBeenLastCalledWith(true);
    cleanup();
    vi.mocked(repo.getProductLabelBackend).mockRejectedValue(networkError);
    open();
    await screen.findByTestId('product-label-load-error');
    fireEvent.click(button('Chiudi')!);
    expect(onClose).toHaveBeenLastCalledWith(false);
  });
});
