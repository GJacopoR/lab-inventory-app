// Stessi casi di backend/tests/test_units.py: le due conversioni devono dare lo stesso esito.
import { describe, it, expect } from 'vitest';
import { canonicalUnit, convertQuantity, isKnownUnit } from './units';

describe('convertQuantity (D47)', () => {
  it.each([
    [500, 'g', 'kg', 0.5],
    [0.5, 'kg', 'g', 500],
    [1500, 'ml', 'l', 1.5],
    [0.33, 'l', 'ml', 330],
    [1, 'g', 'kg', 0.001],
    [12, 'pz', 'pezzi', 12],
    [2, 'kg', ' Kg ', 2],
    [250, 'gr', 'KG', 0.25],
    [6.5, 'kg', 'kg', 6.5],
    [3, 'cartoni', 'cartoni', 3],
  ])('%s %s in %s = %s', (quantity, from, to, expected) => {
    expect(convertQuantity(quantity, from, to)).toEqual({ ok: true, quantity: expected });
  });

  it.each([
    [20, 'pz', 'kg', 'unit'],
    [1, 'kg', 'l', 'unit'],
    [1, 'ml', 'g', 'unit'],
    [3, 'cartoni', 'pz', 'unit'],
    [3, 'pz', 'cartoni', 'unit'],
    [0.5, 'g', 'kg', 'decimals'],
    [1.5, 'ml', 'l', 'decimals'],
  ])('%s %s in %s: non convertibile (%4$s)', (quantity, from, to, reason) => {
    expect(convertQuantity(quantity, from, to)).toEqual({ ok: false, reason });
  });

  it('forma canonica e unità note', () => {
    expect([' KG', 'Litri', 'gr.', 'Pezzi', 'Cartoni '].map(canonicalUnit)).toEqual(['kg', 'l', 'g', 'pz', 'cartoni']);
    expect(isKnownUnit('Litri')).toBe(true);
    expect(isKnownUnit('cartoni')).toBe(false);
  });
});
