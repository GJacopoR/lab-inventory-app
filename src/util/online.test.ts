import { describe, expect, it } from 'vitest';
import { apiErrorMessage } from './online';
import { describeOcrError } from './ocrErrors';

const axiosError = (status: number, detail: unknown) => ({ response: { status, data: { detail } } });

describe('apiErrorMessage', () => {
  it('uses the message of a structured 409 detail (insufficient_stock)', () => {
    const err = axiosError(409, {
      code: 'insufficient_stock',
      message: 'Giacenza insufficiente per lo scarico: disponibili 2, richiesti 5 (lotto indicato).',
      available: 2,
      requested: 5,
    });
    expect(apiErrorMessage(err, 'fallback')).toBe(
      'Giacenza insufficiente per lo scarico: disponibili 2, richiesti 5 (lotto indicato).',
    );
  });

  it('uses the message of other structured errors (product_in_use, integrity_conflict)', () => {
    expect(apiErrorMessage(axiosError(409, { code: 'product_in_use', message: 'In uso.' }), 'f')).toBe('In uso.');
    expect(apiErrorMessage(axiosError(409, { code: 'integrity_conflict', message: 'Conflitto.' }), 'f')).toBe('Conflitto.');
  });

  it('keeps string details and falls back for objects without message', () => {
    expect(apiErrorMessage(axiosError(409, 'Versione review obsoleta.'), 'f')).toBe('Versione review obsoleta.');
    expect(apiErrorMessage(axiosError(409, { code: 'x' }), 'fallback')).toBe('fallback');
    expect(apiErrorMessage(undefined, 'fallback')).toBe('fallback');
  });

  it('429: the message of the server, or a readable one when nginx answers with an HTML page (D57)', () => {
    const nginx = { response: { status: 429, data: '<html><h1>429 Too Many Requests</h1></html>' } };
    const text = 'Troppe richieste in poco tempo: attendi qualche secondo e riprova.';
    expect(apiErrorMessage(nginx, 'fallback')).toBe(text);
    expect(apiErrorMessage(axiosError(429, 'Riprova tra 11 minuti'), 'fallback')).toBe('Riprova tra 11 minuti');
    // OCR: non è colpa del file, cambiare foto non serve.
    expect(describeOcrError(nginx)).toEqual({ kind: 'other', message: text });
  });

  it('never returns an object (safe to render)', () => {
    const msg = apiErrorMessage(axiosError(409, { code: 'insufficient_stock', available: 1, requested: 2 }), 'Errore.');
    expect(typeof msg).toBe('string');
  });
});
