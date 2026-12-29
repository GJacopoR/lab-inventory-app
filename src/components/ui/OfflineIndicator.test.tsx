// D56: il banner offline non promette una sincronizzazione che non esiste e non copre l'intestazione.
import { describe, it, expect, afterEach } from 'vitest';
import React from 'react';
import { render, screen, act, cleanup } from '@testing-library/react';
import { OfflineIndicator } from './OfflineIndicator';

const fire = (type: 'offline' | 'online') => act(() => { window.dispatchEvent(new Event(type)); });

afterEach(() => cleanup());

describe('OfflineIndicator', () => {
  it('offline: dice che non si salva nulla; sparisce al ritorno della connessione', () => {
    render(<OfflineIndicator />);
    expect(screen.queryByTestId('offline-banner')).toBeNull();
    fire('offline');
    const banner = screen.getByTestId('offline-banner');
    expect(banner).toHaveTextContent('Sei offline.');
    expect(banner).toHaveTextContent('non puoi salvare nulla finché non torna la connessione');
    expect(banner.textContent).not.toMatch(/sincronizz/i);
    fire('online');
    expect(screen.queryByTestId('offline-banner')).toBeNull();
  });

  it('sta nel flusso della pagina, non sopra l\'intestazione e il pulsante del menu', () => {
    render(<OfflineIndicator />);
    fire('offline');
    expect(screen.getByTestId('offline-banner').className).not.toMatch(/\b(fixed|absolute|z-50)\b/);
  });
});
