// D53: finestre una sopra l'altra. Esc e clic fuori chiudono solo quella in cima.
import { describe, it, expect } from 'vitest';
import React, { useState } from 'react';
import { createPortal } from 'react-dom';
import { render, screen, fireEvent } from '@testing-library/react';
import { Modal } from './Modal';

function Stacked() {
  const [lower, setLower] = useState(true);
  const [upper, setUpper] = useState(false);
  const [text, setText] = useState('');
  return (
    <Modal isOpen={lower} onClose={() => setLower(false)} title="Sotto">
      {/* Scrivere ridisegna la finestra sotto con un nuovo onClose: non deve tornare in cima. */}
      <input aria-label="testo" value={text} onChange={(e) => setText(e.target.value)} />
      <button onClick={() => setUpper(true)}>apri</button>
      {createPortal(<Modal isOpen={upper} onClose={() => setUpper(false)} title="Sopra">contenuto</Modal>, document.body)}
    </Modal>
  );
}
const titles = () => screen.queryAllByRole('heading').map((h) => h.textContent);
const backdropOf = (title: string) => screen.getByRole('heading', { name: title }).closest('.fixed')!.firstElementChild!;

describe('Modal', () => {
  it('Esc chiude solo la finestra in cima, anche dopo un ridisegno di quella sotto; poi l\'altra', () => {
    render(<Stacked />);
    fireEvent.click(screen.getByRole('button', { name: 'apri' }));
    fireEvent.change(screen.getByLabelText('testo'), { target: { value: 'Pane' } });
    expect(titles()).toEqual(['Sotto', 'Sopra']);
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(titles()).toEqual(['Sotto']);
    expect(screen.getByLabelText('testo')).toHaveValue('Pane');
    // La pagina sotto resta ferma finché c'è una finestra aperta.
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.keyDown(document.body, { key: 'Escape' });
    expect(titles()).toEqual([]);
    expect(document.body.style.overflow).toBe('');
  });

  it('il clic fuori chiude solo la finestra in cima', () => {
    render(<Stacked />);
    fireEvent.click(screen.getByRole('button', { name: 'apri' }));
    fireEvent.click(backdropOf('Sopra'));
    expect(titles()).toEqual(['Sotto']);
    fireEvent.click(backdropOf('Sotto'));
    expect(titles()).toEqual([]);
  });
});
