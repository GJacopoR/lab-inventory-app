// D41: "Apri file" e i documenti della cronologia si aprono con fetch + Bearer + blob, mai con
// una navigazione a /api/... (che il service worker trasformava nell'app).
import { describe, it, expect, vi, beforeEach } from 'vitest';
import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';

vi.mock('../auth/AuthContext', () => ({
  useCapabilities: vi.fn(() => ({
    canRead: true, canCreate: false, canEdit: false, canDelete: false, canAccessSettings: false, canPrintLabels: true,
  })),
}));
vi.mock('../repositories/documentRepository', () => ({
  listDocumentsFromBackend: vi.fn(async () => [
    { id: 7, file_name: 'fattura.pdf', status: 'saved', created_at: '2026-12-14T10:00:00Z' },
  ]),
  uploadDocumentBackend: vi.fn(),
  fetchDocumentFileBackend: vi.fn(),
}));
vi.mock('../util/openBlob', () => ({ openBlobInNewTab: vi.fn() }));

import { fetchDocumentFileBackend } from '../repositories/documentRepository';
import { openBlobInNewTab } from '../util/openBlob';
import Documents, { documentFileErrorMessage } from './Documents';

beforeEach(() => {
  vi.mocked(openBlobInNewTab).mockReset();
  vi.mocked(fetchDocumentFileBackend).mockReset();
});

describe('Documenti: apertura del file (D41)', () => {
  it('clic su un documento della cronologia: blob dal backend autenticato, nessuna navigazione /api', async () => {
    const open = vi.spyOn(window, 'open');
    vi.mocked(openBlobInNewTab).mockImplementation(async (load) => { await load(); });
    vi.mocked(fetchDocumentFileBackend).mockResolvedValue(new Blob(['%PDF']));
    render(<MemoryRouter><Documents /></MemoryRouter>);
    fireEvent.click((await screen.findAllByText('fattura.pdf'))[0]);
    await waitFor(() => expect(fetchDocumentFileBackend).toHaveBeenCalledWith(7));
    expect(vi.mocked(openBlobInNewTab).mock.calls[0][1]).toBe('fattura.pdf');
    expect(open).not.toHaveBeenCalled();
    expect(screen.queryByTestId('document-file-error')).toBeNull();
    open.mockRestore();
  });

  it('401: messaggio di sessione scaduta nella pagina', async () => {
    vi.mocked(openBlobInNewTab).mockRejectedValue(Object.assign(new Error('HTTP 401'), { response: { status: 401 } }));
    render(<MemoryRouter><Documents /></MemoryRouter>);
    fireEvent.click((await screen.findAllByText('fattura.pdf'))[0]);
    expect(await screen.findByTestId('document-file-error')).toHaveTextContent('Sessione scaduta: accedi di nuovo per aprire il documento.');
  });

  it('messaggi per stato HTTP e server irraggiungibile', () => {
    expect(documentFileErrorMessage({ response: { status: 404 } })).toBe('File del documento non trovato sul server.');
    expect(documentFileErrorMessage({ response: { status: 403 } })).toBe('Non hai i permessi per aprire questo documento.');
    expect(documentFileErrorMessage({ response: { status: 500 } })).toBe('Impossibile aprire il documento (errore 500).');
    expect(documentFileErrorMessage(new Error('Network Error'))).toBe('Impossibile aprire il documento: server non raggiungibile.');
  });
});
