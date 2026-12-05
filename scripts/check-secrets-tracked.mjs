#!/usr/bin/env node
/**
 * scripts/check-secrets-tracked.mjs  (npm run check:secrets-tracked)
 *
 * Elenca i file di ambiente (.env, .env.*, *.env) TRACCIATI da git, senza mai
 * leggerne il contenuto: usa solo `git ls-files` (nomi). Sono ammessi i soli
 * modelli *.example. Exit code 1 se è tracciato un file di ambiente non-example.
 */
import { execFileSync } from 'child_process';

const out = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
const files = out.split('\0').filter(Boolean);

const isEnvFile = (f) => {
  const base = f.split('/').pop();
  return base === '.env' || base.startsWith('.env.') || base.endsWith('.env');
};
const isExample = (f) => /\.example$/.test(f);

const envFiles = files.filter(isEnvFile);
const allowed = envFiles.filter(isExample);
const offending = envFiles.filter((f) => !isExample(f));

console.log(`[check:secrets-tracked] File di ambiente tracciati: ${envFiles.length} (modelli .example: ${allowed.length}, altri: ${offending.length})`);
for (const f of allowed) console.log(`  ok      ${f}`);
for (const f of offending) console.log(`  VIETATO ${f}`);

if (offending.length > 0) {
  console.error('[check:secrets-tracked] ERRORE: file di ambiente non-example tracciati. Rimuoverli dall\'indice (git rm --cached) e ruotare i segreti.');
  process.exit(1);
}
console.log('[check:secrets-tracked] OK: nessun file di ambiente reale tracciato (contenuti non letti).');
