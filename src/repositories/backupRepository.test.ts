import { describe, it, expect, vi } from 'vitest';
import { validateBackup, AppBackup } from './backupRepository';

describe('backup validation', () => {
  const makeValidBackup = (overrides: Partial<AppBackup> = {}): AppBackup => ({
    version: '1.0',
    exportedAt: '2024-01-01T00:00:00.000Z',
    suppliers: [],
    products: [],
    inventoryItems: [],
    inventoryLots: [],
    inventoryMovements: [],
    recipes: [],
    recipeIngredients: [],
    productionBatches: [],
    recipePreparations: [],
    documents: [],
    ...overrides,
  });

  it('accepts valid backup structure', () => {
    const validBackup = makeValidBackup();
    expect(validateBackup(validBackup)).toBe(true);
  });

  it('accepts valid backup with populated data', () => {
    const validBackup = makeValidBackup({
      suppliers: [{ id: 's1', name: 'Fornitore', contact: 'tel' }],
    });
    expect(validateBackup(validBackup)).toBe(true);
  });

  it('accepts a pre-v2 backup that still has the legacy users array (ignored on restore)', () => {
    const legacyBackup = makeValidBackup({ users: [{ id: 'u1' }] });
    expect(validateBackup(legacyBackup)).toBe(true);
  });

  it('rejects missing version', () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { version, ...badBackup } = makeValidBackup();
    expect(validateBackup(badBackup as unknown)).toBe(false);
  });

  it('rejects wrong version', () => {
    const badBackup = makeValidBackup({ version: '2.0' } as unknown as AppBackup);
    expect(validateBackup(badBackup)).toBe(false);
  });

  it('rejects missing arrays', () => {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { suppliers, products, inventoryItems, ...badBackup } = makeValidBackup();
    expect(validateBackup(badBackup as unknown)).toBe(false);
  });

  it('rejects null input', () => {
    expect(validateBackup(null)).toBe(false);
  });

  it('rejects non-object input', () => {
    expect(validateBackup('string')).toBe(false);
    expect(validateBackup(123 as unknown)).toBe(false);
  });

  it('rejects arrays instead of objects', () => {
    expect(validateBackup([])).toBe(false);
  });

  it('rejects non-array entity values', () => {
    const badBackup = makeValidBackup({ documents: 'not-an-array' } as unknown as AppBackup);
    expect(validateBackup(badBackup)).toBe(false);
  });

  it('rejects a legacy users key that is not an array', () => {
    const badBackup = makeValidBackup({ users: 'not-an-array' } as unknown as AppBackup);
    expect(validateBackup(badBackup)).toBe(false);
  });
});