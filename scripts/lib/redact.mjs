/**
 * scripts/lib/redact.mjs
 *
 * Redazione dei segreti nelle righe di log prima di mostrarle (npm run e2e:logs).
 * Copre: valori segreti noti (passati dal chiamante, es. letti da .env.e2e e mai
 * stampati), credenziali negli URL, header Authorization/Bearer, token JWT,
 * coppie chiave=valore / "chiave": "valore" con chiavi sensibili, cookie di sessione.
 */

export const MASK = '***';

const SENSITIVE_KEY =
  '(?:[A-Za-z0-9_-]*(?:password|passwd|pwd|secret|token|api[_-]?key|private[_-]?key|credential|authorization|cookie|session[_-]?id|jwt)[A-Za-z0-9_-]*)';

const RULES = [
  // scheme://user:password@host  ->  scheme://user:***@host
  { re: /([a-z][a-z0-9+.-]*:\/\/[^\s:/@]+):([^\s@/]+)@/gi, to: `$1:${MASK}@` },
  // Authorization: Bearer xxx / Basic xxx
  { re: /\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/g, to: `$1 ${MASK}` },
  // Token JWT (header.payload.signature)
  { re: /\beyJ[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{5,}\b/g, to: MASK },
  // "key": "value"  /  'key': 'value'
  {
    re: new RegExp(`(["']${SENSITIVE_KEY}["']\\s*:\\s*)(["'])(?:(?!\\2).)*\\2`, 'gi'),
    to: `$1$2${MASK}$2`,
  },
  // key=value / key: value (env, query string, cookie, header)
  {
    re: new RegExp(`(\\b${SENSITIVE_KEY}\\s*[=:]\\s*)("[^"]*"|'[^']*'|[^\\s&;,]+)`, 'gi'),
    to: `$1${MASK}`,
  },
];

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Restituisce una funzione che redige una riga.
 * @param {string[]} knownSecrets valori esatti da mascherare (ignorati se < 6 caratteri)
 */
export function createRedactor(knownSecrets = []) {
  const secrets = [...new Set(knownSecrets.filter((s) => typeof s === 'string' && s.length >= 6))]
    // I più lunghi prima: un segreto può contenerne un altro.
    .sort((a, b) => b.length - a.length);
  const secretRes = secrets.flatMap((s) => {
    const variants = new Set([s, encodeURIComponent(s)]);
    return [...variants].map((v) => new RegExp(escapeRegExp(v), 'g'));
  });

  return function redact(line) {
    let out = String(line);
    for (const re of secretRes) out = out.replace(re, MASK);
    for (const { re, to } of RULES) out = out.replace(re, to);
    return out;
  };
}

/**
 * Valori di un file env da trattare come segreti: quelli di chiavi dal nome sensibile
 * (password, secret, token, key, ...). Host, porte, nomi e URL senza credenziali restano
 * leggibili; eventuali credenziali dentro gli URL sono comunque coperte dalle regole generiche.
 */
export function secretsFromEnv(env = {}) {
  const SENSITIVE_NAME = /(PASSWORD|PASSWD|PWD|PASS|SECRET|TOKEN|API_?KEY|PRIVATE|CREDENTIAL|SALT|COOKIE)/i;
  return Object.entries(env)
    .filter(([k]) => SENSITIVE_NAME.test(k))
    .map(([, v]) => v);
}

/** Ultime n righe di un testo. */
export function tailLines(text, n) {
  const lines = String(text).split('\n');
  if (lines.length && lines[lines.length - 1] === '') lines.pop();
  if (!(n > 0)) return [];
  return lines.slice(-n);
}
