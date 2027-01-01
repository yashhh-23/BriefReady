/**
 * One number parser and one currency table for every layer: rule extraction (scope, time), the evidence
 * validator (invariants), and hybrid matching (reconcile). Keeping them here means "eleven", "Rs." and
 * "50000 rupees" mean the same thing wherever they are read.
 */

/** Written numbers the engine reads. Everything else ("thirty", "twenty five") is surfaced for clarification. */
export const NUMBER_WORD_VALUES: Readonly<Record<string, number>> = {
  single: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19, twenty: 20,
};

/** Regex alternation (longest first) generated from the single number-word table. */
export const NUMBER_WORD_ALT = Object.keys(NUMBER_WORD_VALUES)
  .sort((a, b) => b.length - a.length)
  .join('|');

const UNSUPPORTED_NUMBER_WORD_RE = /^(?:(?:thirty|forty|fifty|sixty|seventy|eighty|ninety|hundred)(?:-[a-z]+)?|twenty-[a-z]+)$/;
const UNIT_DIGIT_WORDS = new Set(['one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine']);

/** Value of a written number ("eleven" -> 11), or null. Digits are handled by {@link parseNumberText}. */
export function parseNumberWord(word: string): number | null {
  const v = NUMBER_WORD_VALUES[word.toLowerCase()];
  return v === undefined ? null : v;
}

/** Value of a plain digit string or a supported number word. */
export function parseNumberText(text: string): number | null {
  const t = text.trim();
  if (/^\d+$/.test(t)) return Number.parseInt(t, 10);
  return parseNumberWord(t);
}

/**
 * Written numbers the parser does not read ("thirty", "twenty-five", "twenty five"). Callers keep these visible
 * for clarification instead of silently dropping them or reading only the last word ("five").
 * `next` is the following word, used to detect "twenty five".
 */
export function isUnsupportedNumberWord(word: string, next?: string): boolean {
  const w = word.toLowerCase();
  if (UNSUPPORTED_NUMBER_WORD_RE.test(w)) return true;
  return w === 'twenty' && next !== undefined && UNIT_DIGIT_WORDS.has(next.toLowerCase());
}

/** Scale words that may follow an amount ("1.5 lakh", "20k"). */
export const SCALE_WORDS_SRC = String.raw`lakhs?|lacs?|crores?|cr|thousand|million|mn|k|m`;

export const SCALE_MULTIPLIERS: Readonly<Record<string, number>> = {
  k: 1e3, thousand: 1e3, m: 1e6, mn: 1e6, million: 1e6,
  lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, crore: 1e7, crores: 1e7, cr: 1e7,
};

/** Numeric value of an amount token such as "1,50,000", "1.5 lakh", "20k". Null when unreadable. */
export function parseAmountValue(token: string): number | null {
  const m = /^(\d[\d,]*(?:\.\d+)?)\s*([A-Za-z]*)$/.exec(token.trim());
  if (!m) return null;
  const n = Number.parseFloat(m[1]!.replace(/,/g, ''));
  if (!Number.isFinite(n)) return null;
  const scale = m[2]!.toLowerCase();
  if (scale === '') return n;
  const mult = SCALE_MULTIPLIERS[scale];
  return mult === undefined ? null : n * mult;
}

/** Canonical string for a quantity so "1,50,000", "150000" and "1.5 lakh" compare equal. */
export function formatQuantity(value: number): string {
  return String(Math.round(value * 1e6) / 1e6);
}

// ---------------------------------------------------------------- currencies

/**
 * Currency symbols and their normalized code. Policy: "$" is ambiguous (USD, AUD, CAD, SGD...). It normalizes to "usd"
 * for matching only, so "$500" never agrees with "AUD 500" in evidence checks, and the original wording is always kept.
 */
export const CURRENCY_SYMBOLS: Readonly<Record<string, string>> = { '₹': 'inr', $: 'usd', '€': 'eur', '£': 'gbp' };
export const AMBIGUOUS_CURRENCY_SYMBOLS: ReadonlySet<string> = new Set(['$']);

const CURRENCY_ISO_CODES = ['INR', 'USD', 'EUR', 'GBP', 'AUD', 'CAD', 'JPY', 'SGD', 'AED'] as const;
/** Spoken or abbreviated forms that normalize to a code. */
const CURRENCY_WORD_ALIASES: Readonly<Record<string, string>> = { rs: 'inr', rupee: 'inr', rupees: 'inr' };

/** Regex sources generated from the one alias table (use with the `i` flag). */
export const CURRENCY_CODE_SRC = [...CURRENCY_ISO_CODES, String.raw`Rs\.?`, 'rupees?'].join('|');
export const CURRENCY_SYMBOL_SRC = Object.keys(CURRENCY_SYMBOLS)
  .map((s) => s.replace(/[$]/g, '\\$'))
  .join('|');

/** Normalized currency code for a symbol, ISO code, or alias ("Rs.", "rupees" -> "inr"). Undefined when unknown. */
export function normalizeCurrency(raw: string): string | undefined {
  const key = raw.trim().replace(/\.$/, '').toLowerCase();
  const sym = CURRENCY_SYMBOLS[key];
  if (sym) return sym;
  const word = CURRENCY_WORD_ALIASES[key];
  if (word) return word;
  return CURRENCY_ISO_CODES.some((c) => c.toLowerCase() === key) ? key : undefined;
}

const CURRENCY_FIND_RE = new RegExp(String.raw`(${CURRENCY_SYMBOL_SRC})|(?<![A-Za-z0-9])(${CURRENCY_CODE_SRC})(?![A-Za-z0-9])`, 'gi');

/** Every normalized currency named in a piece of text. */
export function findCurrencies(text: string): Set<string> {
  const out = new Set<string>();
  for (const m of text.matchAll(CURRENCY_FIND_RE)) {
    const code = normalizeCurrency((m[1] ?? m[2])!);
    if (code) out.add(code);
  }
  return out;
}

// ---------------------------------------------------------------- quantities in free text

const DIGIT_QUANTITY_RE = new RegExp(
  String.raw`(\d[\d,]*(?:\.\d+)?)(?:[\s\u2009\u202f]*(${SCALE_WORDS_SRC})(?![a-z0-9]))?`,
  'gi',
);
const NUMBER_WORD_RE = new RegExp(String.raw`\b(${NUMBER_WORD_ALT})\b`, 'gi');

/**
 * Exact normalized quantities and currencies in a piece of text. "1,50,000", "150000", and "1.5 lakh"
 * all normalize to 150000; "eleven" normalizes to 11; "₹", "INR", "Rs." and "rupees" all normalize to inr.
 */
export function extractQuantitiesAndCurrencies(text: string): { quantities: Set<string>; currencies: Set<string> } {
  const quantities = new Set<string>();
  for (const m of text.matchAll(DIGIT_QUANTITY_RE)) {
    const base = Number.parseFloat(m[1]!.replace(/,/g, ''));
    if (!Number.isFinite(base)) continue;
    const mult = m[2] ? SCALE_MULTIPLIERS[m[2].toLowerCase()] ?? 1 : 1;
    quantities.add(formatQuantity(base * mult));
  }
  for (const m of text.matchAll(NUMBER_WORD_RE)) {
    quantities.add(String(NUMBER_WORD_VALUES[m[1]!.toLowerCase()]!));
  }
  return { quantities, currencies: findCurrencies(text) };
}

/**
 * Identity of a stated amount: currency and numeric value, so "Rs. 50,000", "₹50000" and "50000 rupees" are equal and
 * "₹1.5 lakh" equals "INR 150000". Null when the text holds no digits. Never converts between currencies.
 */
export function amountIdentity(text: string): string | null {
  const { quantities, currencies } = extractQuantitiesAndCurrencies(text);
  if (quantities.size === 0) return null;
  return `${[...currencies].sort().join('+')}|${[...quantities].sort().join(',')}`;
}

/** True for tokens that are quantities or currency markers rather than meaningful words. */
export function isNumericWord(tok: string): boolean {
  return /^\d+$/.test(tok) || tok in NUMBER_WORD_VALUES || tok in SCALE_MULTIPLIERS || normalizeCurrency(tok) !== undefined;
}
