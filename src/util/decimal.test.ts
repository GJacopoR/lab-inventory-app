// D50: quantità con la virgola nelle ricette e nelle preparazioni.
import { describe, it, expect } from 'vitest';
import { formatDecimal, parseDecimal, roundQuantity } from './decimal';

describe('parseDecimal', () => {
  it.each([
    ['0,5', 0.5], ['0.5', 0.5], ['1,5', 1.5], ['12', 12], [' 0,125 ', 0.125], ['0', 0], ['05', 5],
    ['0,', 0], ['1.', 1], [',5', 0.5],
  ])('«%s» vale %d', (text, value) => {
    expect(parseDecimal(text)).toEqual({ ok: true, value });
  });

  it.each([
    ['', 'empty'], ['   ', 'empty'], ['abc', 'format'], ['1 5', 'format'], ['-1', 'format'], [',', 'format'],
    ['1e3', 'format'], ['1.234,5', 'format'], ['1,2,3', 'format'], ['0,5 kg', 'format'], ['0,1234', 'decimals'],
  ])('«%s» rifiutato (%s)', (text, reason) => {
    expect(parseDecimal(text)).toEqual({ ok: false, reason });
  });
});

describe('formatDecimal e roundQuantity', () => {
  it('virgola, al massimo 3 decimali, nessun separatore delle migliaia', () => {
    expect([0, 0.5, 1.25, 0.125, 1500, 12345.5].map(formatDecimal)).toEqual(['0', '0,5', '1,25', '0,125', '1500', '12345,5']);
    expect(formatDecimal(0.1 + 0.2)).toBe('0,3');
    expect(formatDecimal(undefined)).toBe('');
  });
  it('ciò che si mostra si rilegge uguale', () => {
    for (const n of [0.001, 0.5, 1.005, 999.999, 1500]) {
      expect(parseDecimal(formatDecimal(n))).toEqual({ ok: true, value: n });
    }
  });
  it('arrotonda a 3 decimali', () => {
    expect(roundQuantity(0.1 + 0.2)).toBe(0.3);
    expect(roundQuantity(1.1 - 1)).toBe(0.1);
  });
});
