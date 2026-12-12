// Guardia: nessun console.* nel codice dell'app che possa scrivere dati personali (email,
// utente, credenziali) o oggetti di errore interi (un errore axios contiene gli header della
// richiesta, token compreso, e i dati inviati). Ammessi solo i messaggi elencati sotto.
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const REPO = process.cwd();
const SRC = path.join(REPO, 'src');

function files(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(d.name) && !/\.test\.(ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

/** Chiamate ammesse: file e testo esatto della riga (senza spazi iniziali). */
const ALLOWED: Record<string, string[]> = {
  'src/main.tsx': ["console.error('IndexedDB initialization failed:', err);"],
  'src/pages/Documents.tsx': ["console.error('Upload documento fallito', err?.response?.status ?? 'senza risposta');"],
};

describe('console.* senza dati personali', () => {
  it('ogni console.* del codice dell\'app è nella lista ammessa', () => {
    const offenders: string[] = [];
    for (const file of files(SRC)) {
      const rel = path.relative(REPO, file);
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        if (/\bconsole\.(log|info|debug|warn|error|trace|dir|table)\b/.test(line)) {
          if (!(ALLOWED[rel] ?? []).includes(line.trim())) offenders.push(`${rel}:${i + 1}: ${line.trim()}`);
        }
      });
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });
});
