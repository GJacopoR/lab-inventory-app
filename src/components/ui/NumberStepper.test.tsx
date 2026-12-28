// D50: "0,5" si scrive; un testo vuoto o sbagliato non lascia mai in silenzio il numero di prima.
import { describe, it, expect, vi } from 'vitest';
import React, { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NumberStepper } from './NumberStepper';

function setup(initial: number, props: Partial<React.ComponentProps<typeof NumberStepper>> = {}) {
  const onChange = vi.fn();
  function Host() {
    const [value, setValue] = useState(initial);
    return (
      <form>
        <NumberStepper label="Resa" value={value} onChange={(v) => { onChange(v); setValue(v); }} {...props} />
        <button type="button" onClick={() => setValue(7.25)}>da fuori</button>
      </form>
    );
  }
  render(<Host />);
  const input = screen.getByRole<HTMLInputElement>('textbox', { name: 'Resa' });
  return { onChange, input, last: () => onChange.mock.calls.at(-1)?.[0] };
}

describe('NumberStepper', () => {
  it('"0,5" digitato un tasto alla volta: il testo resta com\'è, il modulo riceve 0.5 e può essere inviato', async () => {
    const { input, last } = setup(0);
    expect(input).toHaveAttribute('inputmode', 'decimal');
    await userEvent.type(input, '0,', { initialSelectionStart: 0, initialSelectionEnd: 1 });
    expect(input).toHaveValue('0,');
    expect(input).not.toHaveAttribute('aria-invalid');
    await userEvent.type(input, '5');
    expect(input).toHaveValue('0,5');
    expect(last()).toBe(0.5);
    expect(input.form!.checkValidity()).toBe(true);
  });

  it('entrando nel campo il valore proposto si sostituisce scrivendo', async () => {
    const { input, last } = setup(0);
    await userEvent.tab();
    await userEvent.keyboard('5');
    expect(input).toHaveValue('5');
    expect(last()).toBe(5);
  });

  it('punto accettato; all\'uscita dal campo il testo diventa quello normale con la virgola', () => {
    const { input, last } = setup(0);
    fireEvent.change(input, { target: { value: '01.50' } });
    expect(last()).toBe(1.5);
    expect(input).toHaveValue('01.50');
    fireEvent.blur(input);
    expect(input).toHaveValue('1,5');
  });

  it.each([
    ['', 'Scrivi un numero, es. 0,5'],
    ['1.234,5', 'Scrivi un numero, es. 0,5'],
    ['0,1234', 'Al massimo 3 decimali'],
  ])('«%s»: riferisce 0, segnala il campo e non rimette il numero di prima', (typed, hint) => {
    const { input, last } = setup(5);
    fireEvent.change(input, { target: { value: typed } });
    expect(last()).toBe(0);
    fireEvent.blur(input);
    expect(input).toHaveValue(typed);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(hint);
    fireEvent.change(input, { target: { value: '2' } });
    expect(last()).toBe(2);
    expect(input).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(hint)).toBeNull();
  });

  it('+ e - partono da 0,5: 1,5, poi 0,5, poi 0 e mai sotto il minimo', () => {
    const { input, onChange } = setup(0.5);
    const minus = screen.getByRole('button', { name: 'Diminuisci: Resa' });
    fireEvent.click(screen.getByRole('button', { name: 'Aumenta: Resa' }));
    expect(input).toHaveValue('1,5');
    fireEvent.click(minus);
    fireEvent.click(minus);
    expect(input).toHaveValue('0');
    expect(minus).toBeDisabled();
    expect(onChange.mock.calls.map(([v]) => v)).toEqual([1.5, 0.5, 0]);
  });

  it('+ arrotonda a 3 decimali, si ferma al massimo e riparte da un testo non valido', () => {
    const { input, last } = setup(1.1, { step: 0.1, max: 1.25 });
    const plus = screen.getByRole('button', { name: 'Aumenta: Resa' });
    fireEvent.click(plus);
    expect(last()).toBe(1.2);
    fireEvent.click(plus);
    expect(input).toHaveValue('1,25');
    expect(plus).toBeDisabled();
    fireEvent.change(input, { target: { value: '3' } });
    expect(last()).toBe(0);
    expect(input).toHaveAccessibleDescription('Massimo 1,25');
    fireEvent.click(plus);
    expect(input).toHaveValue('0,1');
  });

  it('un valore cambiato da fuori riscrive il testo', () => {
    const { input } = setup(1500);
    expect(input).toHaveValue('1500');
    fireEvent.click(screen.getByRole('button', { name: 'da fuori' }));
    expect(input).toHaveValue('7,25');
  });
});
