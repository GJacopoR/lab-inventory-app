// D41: il file di un documento si apre come blob scaricato con le API autenticate.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { openBlobInNewTab } from './openBlob';

const fakeTab = () => ({
  closed: false,
  opener: {} as unknown,
  document: { title: '', body: { textContent: '' } },
  location: { href: '' },
  close: vi.fn(),
});

beforeEach(() => {
  vi.useFakeTimers();
  (URL as any).createObjectURL = vi.fn(() => 'blob:http://test/abc');
  (URL as any).revokeObjectURL = vi.fn();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('openBlobInNewTab', () => {
  it('apre la scheda subito (prima del caricamento), poi la porta sul blob; nessun URL /api', async () => {
    const tab = fakeTab();
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as any);
    let resolve!: (b: Blob) => void;
    const pending = openBlobInNewTab(() => new Promise<Blob>((r) => { resolve = r; }));
    expect(open).toHaveBeenCalledWith('', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.document.body.textContent).toBe('Caricamento del documento…');
    resolve(new Blob(['%PDF'], { type: 'application/pdf' }));
    await pending;
    expect(tab.location.href).toBe('blob:http://test/abc');
    expect(open.mock.calls.flat().some((a) => String(a).includes('/api/'))).toBe(false);
    vi.advanceTimersByTime(60_000);
    expect(URL.revokeObjectURL).toHaveBeenCalledWith('blob:http://test/abc');
  });

  it('errore nel caricamento: chiude la scheda vuota e rilancia', async () => {
    const tab = fakeTab();
    vi.spyOn(window, 'open').mockReturnValue(tab as any);
    const err = Object.assign(new Error('HTTP 401'), { response: { status: 401 } });
    await expect(openBlobInNewTab(() => Promise.reject(err))).rejects.toBe(err);
    expect(tab.close).toHaveBeenCalled();
    expect(URL.createObjectURL).not.toHaveBeenCalled();
  });

  it('popup bloccato: apre il blob con un link temporaneo', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    let clicked: HTMLAnchorElement | null = null;
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      clicked = this;
    });
    await openBlobInNewTab(async () => new Blob(['x'], { type: 'image/png' }), 'foto.png');
    expect(click).toHaveBeenCalledTimes(1);
    const a = clicked as unknown as HTMLAnchorElement;
    expect(a.href).toBe('blob:http://test/abc');
    expect(a.download).toBe('foto.png');
    expect(document.querySelector('a[href^="blob:"]')).toBeNull();
  });
});
