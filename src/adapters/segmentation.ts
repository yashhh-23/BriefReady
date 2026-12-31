import type { SegmenterAdapter, SentenceSegment } from '../domain/types';

const ABBREVIATIONS = new Set([
  'e.g.',
  'i.e.',
  'etc.',
  'vs.',
  'mr.',
  'mrs.',
  'ms.',
  'dr.',
  'st.',
  'no.',
  'approx.',
  'inc.',
  'ltd.',
]);

function isLikelyBreak(line: string, dotIndex: number): boolean {
  const ch = line[dotIndex];
  if (ch === '!' || ch === '?') return true;
  if (ch !== '.') return false;

  const prev = dotIndex > 0 ? line[dotIndex - 1] : '';
  const next = dotIndex + 1 < line.length ? line[dotIndex + 1] : '';

  // Decimal numbers like 4.50 or version numbers like 1.2
  if (prev && next && /\d/.test(prev) && /\d/.test(next)) return false;

  // URLs like example.com/path
  if (prev && next && /[A-Za-z0-9]/.test(prev) && /[A-Za-z0-9]/.test(next)) return false;

  // Next char must be whitespace or end of line
  if (next && !/\s/.test(next)) return false;

  // Check abbreviations and numbered list prefixes (e.g. "1. ")
  let wordStart = dotIndex;
  while (wordStart > 0 && !/\s/.test(line[wordStart - 1] ?? '')) {
    wordStart--;
  }
  const token = line.slice(wordStart, dotIndex + 1).toLowerCase();
  if (ABBREVIATIONS.has(token)) return false;
  // "Rs. 50,000": the rupee abbreviation is followed by an amount, not a new sentence.
  if (token === 'rs.' && /^\s*\d/.test(line.slice(dotIndex + 1))) return false;
  if (/^\d+\.$/.test(token) && wordStart === 0) return false;
  if (/^[a-z]\.$/i.test(token)) return false;

  return true;
}

/**
 * Conservative fallback sentence splitter when Intl.Segmenter is unavailable.
 */
export function createFallbackSegmenter(): SegmenterAdapter {
  return {
    kind: 'fallback',
    segmentSentences(line: string, baseOffset: number, lineIndex: number): SentenceSegment[] {
      const results: SentenceSegment[] = [];
      let segStart = 0;

      for (let i = 0; i < line.length; i++) {
        if (isLikelyBreak(line, i)) {
          const end = i + 1;
          pushTrimmedSegment(results, line, segStart, end, baseOffset, lineIndex);
          segStart = end;
        }
      }

      if (segStart < line.length) {
        pushTrimmedSegment(results, line, segStart, line.length, baseOffset, lineIndex);
      }

      return results;
    },
  };
}

function pushTrimmedSegment(
  out: SentenceSegment[],
  line: string,
  rawStart: number,
  rawEnd: number,
  baseOffset: number,
  lineIndex: number,
): void {
  let start = rawStart;
  let end = rawEnd;
  while (start < end && (line[start] === ' ' || line[start] === '\t')) start++;
  while (end > start && (line[end - 1] === ' ' || line[end - 1] === '\t')) end--;
  if (end <= start) return;
  out.push({
    text: line.slice(start, end),
    start: baseOffset + start,
    end: baseOffset + end,
    lineIndex,
  });
}

/**
 * Create an Intl.Segmenter-backed sentence segmenter with safe merging for
 * decimals, abbreviations, and URLs, falling back to line/punctuation splitting
 * if Intl.Segmenter is unavailable or throws.
 */
export function createIntlSegmenter(): SegmenterAdapter {
  const hasIntl =
    typeof Intl !== 'undefined' &&
    typeof (Intl as unknown as { Segmenter?: unknown }).Segmenter === 'function';

  if (!hasIntl) {
    return createFallbackSegmenter();
  }

  let nativeSegmenter: Intl.Segmenter;
  try {
    nativeSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
  } catch {
    return createFallbackSegmenter();
  }

  return {
    kind: 'intl',
    segmentSentences(line: string, baseOffset: number, lineIndex: number): SentenceSegment[] {
      const results: SentenceSegment[] = [];
      try {
        const rawSegments = Array.from(nativeSegmenter.segment(line));
        let pendingStart: number | null = null;

        for (let idx = 0; idx < rawSegments.length; idx++) {
          const part = rawSegments[idx];
          if (!part) continue;
          const start: number = pendingStart ?? part.index;
          const end = part.index + part.segment.length;
          const lastNonSpace = findLastNonSpace(line, start, end);

          const isLast = idx === rawSegments.length - 1;
          if (!isLast && lastNonSpace >= 0) {
            const ch = line[lastNonSpace];
            if ((ch === '.' || ch === '!' || ch === '?') && !isLikelyBreak(line, lastNonSpace)) {
              pendingStart = start;
              continue;
            }
          }

          pushTrimmedSegment(results, line, start, end, baseOffset, lineIndex);
          pendingStart = null;
        }

        if (pendingStart !== null) {
          pushTrimmedSegment(results, line, pendingStart, line.length, baseOffset, lineIndex);
        }
      } catch {
        return createFallbackSegmenter().segmentSentences(line, baseOffset, lineIndex);
      }

      return results;
    },
  };
}

function findLastNonSpace(line: string, start: number, end: number): number {
  for (let i = end - 1; i >= start; i--) {
    const ch = line[i];
    if (ch !== ' ' && ch !== '\t') return i;
  }
  return -1;
}
