// Contenuto e stampa dell'etichetta.
// - Contenuto: testo esatto, uguale in anteprima e nel blocco di stampa.
// - D40: il blocco di stampa è in un portal su <body> (fuori da #root), nascosto a schermo.
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup, screen } from '@testing-library/react';
import React from 'react';
import backendResponse from '../../test/fixtures/backendPreparation.json';
import { mapPreparation } from '../../repositories/recipeBackendRepository';
import type { RecipePreparation } from '../../domain/recipeTypes';
import { LabelPreviewModal, PRINT_LABEL_CSS } from './LabelPreviewModal';

afterEach(() => cleanup());

const prep = mapPreparation(backendResponse).label;

function renderLabel(changes: Partial<RecipePreparation> = {}) {
  render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={{ ...prep, ...changes }} />);
  return {
    preview: document.querySelector('.print-none.border-2')!.textContent!,
    printed: document.querySelector('.print-label')!.textContent!,
  };
}

describe('LabelPreviewModal: contenuto dell\'etichetta', () => {
  it('testo completo, identico in anteprima e in stampa', () => {
    const { preview, printed } = renderLabel();
    expect(printed).toBe(
      'Pane al latte' +
      'L20260310-01' +
      'Quantità netta: 5 kg' +
      'Ingredienti:' +
      'farina di grano tenero tipo 00 (Cereali contenenti glutine), Latte intero (Latte), Sale fino' +
      'Può contenere: Frutta a guscio' +
      'Da consumarsi entro il 13/03/2026' +
      'Conservare refrigerato' +
      'IT 1234 CE',
    );
    expect(preview).toBe(printed);
  });

  it('TMC e luogo asciutto in italiano; nessun testo inglese', () => {
    const { preview, printed } = renderLabel({ dateType: 'best_before', storageCondition: 'dry_place' });
    for (const text of [preview, printed]) {
      expect(text).toContain('Da consumarsi preferibilmente entro il 13/03/2026');
      expect(text).toContain('Conservare in luogo fresco e asciutto');
      expect(text).not.toMatch(/Best before|Use by|aspro/);
    }
  });

  it('"Può contenere" assente senza tracce, anche nelle etichette importate (campo mancante)', () => {
    for (const mayContainSnapshot of [[], undefined]) {
      const { preview, printed } = renderLabel({ mayContainSnapshot });
      expect(preview + printed).not.toContain('Può contenere');
      cleanup();
    }
  });

  it('l\'operatore non è in etichetta: solo una nota a schermo; senza stabilimento nessuna riga vuota', () => {
    const { preview, printed } = renderLabel({ plantCode: '' });
    expect(preview + printed).not.toContain('operatore@example.it');
    expect(document.querySelectorAll('.print-info')).toHaveLength(0);
    const notes = screen.getByTestId('label-screen-notes');
    expect(notes.textContent).toContain('Preparata da operatore@example.it');
    expect(notes.className).toContain('print-none');
  });

  it('avvisi a schermo: ingredienti senza peso (pz) e vecchie etichette non in ordine di peso', () => {
    renderLabel();
    expect(screen.queryByTestId('label-order-warning')).toBeNull();
    expect(screen.queryByTestId('label-wrong-order')).toBeNull();
    cleanup();

    const [farina, latte, sale] = prep.ingredientSnapshot;
    renderLabel({ ingredientSnapshot: [farina, { ...sale, labelName: 'uova', quantity: 6, unit: 'pz' }] });
    expect(screen.getByTestId('label-order-warning').textContent).toContain('uova');
    expect(screen.queryByTestId('label-wrong-order')).toBeNull();
    cleanup();

    const { printed } = renderLabel({ ingredientSnapshot: [{ ...sale, quantity: 30, unit: 'g' }, farina, latte] });
    expect(screen.getByTestId('label-wrong-order')).toBeTruthy();
    expect(printed).not.toContain('ordine di peso');
  });
});

describe('LabelPreviewModal: allergeni mai verificati (D49)', () => {
  it('etichetta creata prima della verifica: avviso a schermo, mai in stampa; stampa ancora possibile', () => {
    renderLabel();
    expect(screen.queryByTestId('label-unverified')).toBeNull();
    cleanup();
    const [first, ...rest] = prep.ingredientSnapshot;
    const { printed } = renderLabel({ ingredientSnapshot: [{ ...first, allergensVerifiedAt: undefined }, ...rest] });
    expect(screen.getByTestId('label-unverified').textContent).toContain('mai verificati');
    expect(printed).not.toContain('verificati');
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeEnabled();
  });
});

describe('LabelPreviewModal: etichetta senza ingredienti (D60)', () => {
  it('avviso a schermo, mai in stampa; nessun avviso con gli ingredienti', () => {
    renderLabel();
    expect(screen.queryByTestId('label-no-ingredients')).toBeNull();
    cleanup();
    const { preview, printed } = renderLabel({ ingredientSnapshot: [], allergenSnapshot: [], mayContainSnapshot: [] });
    const warning = screen.getByTestId('label-no-ingredients');
    expect(warning.textContent).toContain('senza ingredienti');
    expect(warning.closest('.print-none')).not.toBeNull();
    expect(preview + printed).not.toContain('senza ingredienti');
  });
});

describe('LabelPreviewModal: stampa (D40)', () => {
  it('un solo blocco di stampa, figlio diretto di <body> e fuori dal contenitore della pagina', () => {
    const { container } = render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={prep} />);
    const blocks = document.querySelectorAll('.print-label');
    expect(blocks).toHaveLength(1);
    expect(blocks[0].parentElement).toBe(document.body);
    expect(container.contains(blocks[0])).toBe(false);
    // L'anteprima resta nella modale, dentro la pagina.
    expect(container.querySelector('.print-none.border-2')).not.toBeNull();
  });

  it('CSS: nascosto a schermo; in stampa solo il blocco, in flusso normale (niente position: fixed)', () => {
    expect(PRINT_LABEL_CSS).toMatch(/@media screen\s*{\s*\.print-label\s*{\s*display: none !important;/);
    expect(PRINT_LABEL_CSS).toContain('body > *:not(.print-label) { display: none !important; }');
    expect(PRINT_LABEL_CSS).toContain('position: static !important');
    expect(PRINT_LABEL_CSS).not.toMatch(/position:\s*fixed/);
    expect(PRINT_LABEL_CSS).not.toMatch(/visibility:\s*hidden/);
  });

  it('modale chiusa: nessun blocco di stampa nel documento', () => {
    render(<LabelPreviewModal isOpen={false} onClose={() => undefined} preparation={prep} />);
    expect(document.querySelectorAll('.print-label')).toHaveLength(0);
  });
});

describe('LabelPreviewModal: preparazione annullata (D67)', () => {
  it('avviso solo a schermo: anteprima e blocco di stampa restano identici', () => {
    const markup = () => [document.querySelector('.print-none.border-2')!.outerHTML, document.querySelector('.print-label')!.outerHTML];
    render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={prep} />);
    const normal = markup();
    expect(screen.queryByTestId('label-voided')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeEnabled();
    cleanup();

    render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={prep} voided="da anna il 11/03/2026 alle 09:00: errata" />);
    expect(markup()).toEqual(normal);
    const notice = screen.getByTestId('label-voided');
    expect(notice).toHaveTextContent('Preparazione annullata: non usare questa etichetta.');
    expect(notice).toHaveTextContent('Annullata da anna il 11/03/2026 alle 09:00: errata');
    expect(notice).toHaveClass('print-none');
    expect(notice.closest('.print-label')).toBeNull();
    expect(screen.getByRole('button', { name: 'Stampa etichetta' })).toBeDisabled();
  });
});
