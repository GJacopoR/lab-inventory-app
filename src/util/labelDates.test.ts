// D43: giorni di calendario della data di produzione e della scadenza, senza passare da UTC.
import { afterEach, describe, expect, it, vi } from 'vitest';
import { formatDay, labelExpiry, localToday, oldestProductionDay, productionDateError } from './labelDates';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('localToday', () => {
  // Ora locale: in Italia alle 00:30 (01:30 con l'ora legale) il giorno UTC è ancora quello prima. Se i
  // test girano in UTC (CI) i due giorni coincidono: lì conta il controllo su toISOString.
  it.each([
    [new Date(2026, 11, 26, 23, 59), '2026-12-26'],
    [new Date(2026, 11, 27, 0, 30), '2026-12-27'],
    [new Date(2026, 6, 14, 23, 59), '2026-07-14'],
    [new Date(2026, 6, 15, 1, 30), '2026-07-15'],
    [new Date(2027, 0, 1, 0, 30), '2027-01-01'],
  ])('%s → %s', (now, day) => {
    vi.useFakeTimers({ toFake: ['Date'], now });
    const viaUtc = vi.spyOn(Date.prototype, 'toISOString');
    expect(localToday()).toBe(day);
    expect(viaUtc).not.toHaveBeenCalled();
  });
});

describe('labelExpiry', () => {
  // Stessi casi di test_expiry_date in backend/tests/test_recipes.py.
  it.each([
    ['2026-01-30', '3_days', '2026-02-02'],
    ['2026-12-28', '7_days', '2027-01-04'],
    ['2026-06-15', '2_years', '2028-06-15'],
    ['2028-02-29', '2_years', '2030-02-28'],
  ] as const)('%s, %s → %s', (produced, preset, expected) => {
    expect(labelExpiry(produced, preset)).toBe(expected);
  });

  it('il cambio dell\'ora non sposta il giorno', () => {
    expect(labelExpiry('2026-03-27', '3_days')).toBe('2026-03-30');
    expect(labelExpiry('2026-10-23', '3_days')).toBe('2026-10-26');
  });
});

describe('productionDateError', () => {
  it('oggi e fino a 366 giorni fa vanno bene; futuro, oltre un anno e campo vuoto no', () => {
    const today = '2026-12-27';
    expect(oldestProductionDay(today)).toBe('2025-12-26');
    expect(productionDateError(today, today)).toBeNull();
    expect(productionDateError('2025-12-26', today)).toBeNull();
    expect(productionDateError('2026-12-28', today)).toBe('La data di produzione non può essere nel futuro.');
    expect(productionDateError('2025-12-25', today)).toContain('oltre un anno fa');
    // Anno digitato a metà sulla tastiera del computer.
    expect(productionDateError('0002-12-27', today)).toContain('oltre un anno fa');
    expect(productionDateError('', today)).toBe('Indica la data di produzione.');
  });
});

it('formatDay: giorno/mese/anno con gli zeri', () => {
  expect(formatDay('2027-01-03')).toBe('03/01/2027');
});
