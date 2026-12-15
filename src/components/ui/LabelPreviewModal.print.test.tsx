// D40: il blocco di stampa è in un portal su <body> (fuori da #root), nascosto a schermo, e
// l'etichetta (anteprima e stampa) ha lo stesso markup della versione precedente a PR-B
// (fixture src/test/fixtures/labelMarkup.pre-pr-b.json, catturata dal componente di dev @ 6c674669).
import { describe, it, expect, afterEach } from 'vitest';
import { render, cleanup } from '@testing-library/react';
import React from 'react';
import backendResponse from '../../test/fixtures/backendPreparation.json';
import before from '../../test/fixtures/labelMarkup.pre-pr-b.json';
import { mapPreparation } from '../../repositories/recipeBackendRepository';
import { LabelPreviewModal, PRINT_LABEL_CSS } from './LabelPreviewModal';

afterEach(() => cleanup());

const prep = mapPreparation(backendResponse).label;

describe('LabelPreviewModal: stampa (D40)', () => {
  it('etichetta identica alla versione precedente: anteprima e blocco di stampa', () => {
    render(<LabelPreviewModal isOpen onClose={() => undefined} preparation={prep} />);
    expect(document.querySelector('.print-none.border-2')!.outerHTML).toBe(before.preview);
    expect(document.querySelector('.print-label')!.innerHTML).toBe(before.printed);
  });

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
