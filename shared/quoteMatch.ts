/**
 * Pure quote lookup shared by the server verbatim check and the browser anchor.
 *
 * Order of evidence:
 * 1. An exact, unique occurrence of the quote inside the declared segment.
 * 2. Only when the exact text is absent: the same lookup after NFC normalization, whitespace collapse and
 *    an explicit allowlist of typographic quote variants. The result is mapped back to the original text, so
 *    callers always highlight and store the exact original substring.
 *
 * More than one possible occurrence is reported as ambiguous and needs review. An absent quote is absent.
 * There is no similarity matching of any kind. Case, dashes and word changes are never normalized.
 */

export type QuoteMatch =
  | { status: 'found'; kind: 'exact' | 'normalized'; start: number; end: number }
  | { status: 'ambiguous' }
  | { status: 'absent' };

export interface QuoteMatcherStats {
  /** Number of segments whose normalized form and offset map were built so far. */
  normalizedSegments: number;
}

export interface QuoteMatcher {
  /** Offsets in the result are relative to `segment.text`. */
  match(segment: { segmentId: number; text: string }, quote: string): QuoteMatch;
  stats(): QuoteMatcherStats;
}

interface NormalizedText {
  text: string;
  /** For each normalized UTF-16 unit, the original index where its source cluster starts. */
  starts: number[];
  /** For each normalized UTF-16 unit, the original index just after its source cluster. */
  ends: number[];
}

const QUOTE_VARIANTS: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201a': "'",
  '\u201b': "'",
  '\u02bc': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u201e': '"',
  '\u201f': '"',
};

const WHITESPACE_RE = /\s/;
const COMBINING_RE = /\p{M}/u;

function isHighSurrogate(code: number): boolean {
  return code >= 0xd800 && code <= 0xdbff;
}

/** NFC + whitespace collapse + allowed quote variants, with an offset map back to the original. Linear time. */
function normalizeWithMap(text: string): NormalizedText {
  const out: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  while (i < text.length) {
    const first = text[i]!;
    if (WHITESPACE_RE.test(first)) {
      let j = i + 1;
      while (j < text.length && WHITESPACE_RE.test(text[j]!)) j++;
      out.push(' ');
      starts.push(i);
      ends.push(j);
      i = j;
      continue;
    }
    // A cluster is one code point plus any combining marks, so NFC can recompose it as a unit.
    let j = i + 1;
    if (isHighSurrogate(text.charCodeAt(i)) && j < text.length) j++;
    while (j < text.length && COMBINING_RE.test(text[j]!)) j++;
    const normalized = text.slice(i, j).normalize('NFC');
    for (const unit of normalized) {
      const mapped = QUOTE_VARIANTS[unit] ?? unit;
      for (let k = 0; k < mapped.length; k++) {
        out.push(mapped[k]!);
        starts.push(i);
        ends.push(j);
      }
    }
    i = j;
  }
  return { text: out.join(''), starts, ends };
}

/** Count occurrences (overlapping) up to 2 and return the first index. */
function findUnique(haystack: string, needle: string): { count: 0 | 1 | 2; index: number } {
  const first = haystack.indexOf(needle);
  if (first < 0) return { count: 0, index: -1 };
  const second = haystack.indexOf(needle, first + 1);
  return { count: second >= 0 ? 2 : 1, index: first };
}

export function createQuoteMatcher(): QuoteMatcher {
  const cache = new Map<number, { text: string; normalized: NormalizedText }>();

  const normalizedFor = (segment: { segmentId: number; text: string }): NormalizedText => {
    const hit = cache.get(segment.segmentId);
    if (hit && hit.text === segment.text) return hit.normalized;
    const normalized = normalizeWithMap(segment.text);
    cache.set(segment.segmentId, { text: segment.text, normalized });
    return normalized;
  };

  return {
    match(segment, quote) {
      if (quote.trim().length === 0) return { status: 'absent' };

      const exact = findUnique(segment.text, quote);
      if (exact.count === 2) return { status: 'ambiguous' };
      if (exact.count === 1) {
        return { status: 'found', kind: 'exact', start: exact.index, end: exact.index + quote.length };
      }

      const needle = normalizeWithMap(quote).text.trim();
      if (needle.length === 0) return { status: 'absent' };
      const normalized = normalizedFor(segment);
      const hit = findUnique(normalized.text, needle);
      if (hit.count === 0) return { status: 'absent' };
      if (hit.count === 2) return { status: 'ambiguous' };
      return {
        status: 'found',
        kind: 'normalized',
        start: normalized.starts[hit.index]!,
        end: normalized.ends[hit.index + needle.length - 1]!,
      };
    },
    stats() {
      return { normalizedSegments: cache.size };
    },
  };
}

/** One-off lookup for callers that only check a single quote. */
export function matchQuote(text: string, quote: string): QuoteMatch {
  return createQuoteMatcher().match({ segmentId: 0, text }, quote);
}
