import { normalizeToken } from '../domain/evidence';
import type { SentenceSegment, Token } from '../domain/types';

/**
 * Token pattern capturing:
 * - HTML-like literal tags (e.g. <b>SALE</b>) so untrusted markup stays intact as literal text
 * - URLs (conservatively)
 * - Numeric dates like 03/04 or 2027-05-12
 * - Numbers with decimals/commas/suffixes like 20,000 or 4.50 or 20k
 * - Words with internal apostrophes (straight/smart), hyphens, combining marks
 * - Currency symbols ₹ $ € £
 */
const TOKEN_RE =
  /<\/?[A-Za-z][A-Za-z0-9]*>[^<]*<\/[A-Za-z][A-Za-z0-9]*>|https?:\/\/[^\s]+|\d{1,4}[/-]\d{1,2}(?:[/-]\d{1,4})?|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?[kKmM]?|[\p{L}\p{M}]+(?:['\u2019-][\p{L}\p{M}]+)*|[₹$€£]|[:;,.!?()]/gu;

export function tokenizeSentence(segment: SentenceSegment, sentenceIndex: number): Token[] {
  const tokens: Token[] = [];
  TOKEN_RE.lastIndex = 0;

  let match: RegExpExecArray | null;
  while ((match = TOKEN_RE.exec(segment.text)) !== null) {
    const raw = match[0];
    if (!raw) continue;
    const start = segment.start + match.index;
    const end = start + raw.length;
    tokens.push({
      raw,
      norm: normalizeToken(raw),
      start,
      end,
      sentenceIndex,
    });
  }

  return tokens;
}

export function trimTrailingPunctuation(source: string, start: number, end: number): { start: number; end: number } {
  let s = start;
  let e = end;
  while (s < e && (source[s] === ' ' || source[s] === '\t' || source[s] === ',' || source[s] === ';')) s++;
  while (
    e > s &&
    (source[e - 1] === ' ' ||
      source[e - 1] === '\t' ||
      source[e - 1] === '.' ||
      source[e - 1] === ',' ||
      source[e - 1] === ';')
  ) {
    e--;
  }
  return { start: s, end: e };
}
