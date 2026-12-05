// Guardia (audit D07, PR-7): il flusso OCR legacy in-browser non deve tornare.
// L'OCR passa solo dal backend (POST /documents/{id}/ocr → servizio OCR), mai dal browser.
import fs from 'fs';
import path from 'path';
import { describe, expect, it } from 'vitest';

const REPO = process.cwd();
const SRC = path.join(REPO, 'src');
const SELF = path.join(SRC, 'api', 'legacyOcrGuard.test.ts');

function files(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
    const p = path.join(dir, d.name);
    if (d.isDirectory()) return files(p);
    return /\.(ts|tsx)$/.test(d.name) ? [p] : [];
  });
}

const FORBIDDEN: Array<[string, RegExp]> = [
  ['endpoint OCR diretto /ocr/extract', /\/ocr\/extract/],
  ['tesseract.js (OCR in-browser)', /tesseract/i],
  ['hook legacy useOCRReview', /useOCRReview/],
  ['client legacy services/ocrApi', /services\/ocrApi/],
  ['variabile legacy VITE_API_BASE_URL', /VITE_API_BASE_URL/],
];

describe('legacy OCR flow stays removed', () => {
  it('no source file references the legacy in-browser OCR flow', () => {
    const offenders: string[] = [];
    for (const file of [...files(SRC), ...files(path.join(REPO, 'tests'))]) {
      if (file === SELF) continue;
      const text = fs.readFileSync(file, 'utf8');
      for (const [label, re] of FORBIDDEN) {
        if (re.test(text)) offenders.push(`${path.relative(REPO, file)}: ${label}`);
      }
    }
    expect(offenders, offenders.join('\n')).toEqual([]);
  });

  it('tesseract.js is not a dependency and no .traineddata asset is in the repo root', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, 'package.json'), 'utf8'));
    expect(Object.keys({ ...pkg.dependencies, ...pkg.devDependencies })).not.toContain('tesseract.js');
    expect(fs.readdirSync(REPO).filter((f) => f.endsWith('.traineddata'))).toEqual([]);
  });
});
