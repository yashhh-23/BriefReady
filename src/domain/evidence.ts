import { MAX_SOURCE_CODE_POINTS, type Span } from './types';

/**
 * Invisible / zero-width characters considered blank ONLY when determining
 * whether the entire message contains no visible content.
 * Legitimate joiners inside words and emoji are always preserved verbatim in the source.
 */
const INVISIBLE_CODE_POINTS = new Set([
  0x00a0, 0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x200b,
  0x200c, 0x200d, 0x2028, 0x2029, 0x2060, 0x3164, 0xfeff, 0xffa0,
]);

function isInvisibleOnly(source: string): boolean {
  for (let i = 0; i < source.length; i++) {
    const ch = source[i]!;
    if (/\s/.test(ch)) continue;
    if (INVISIBLE_CODE_POINTS.has(source.charCodeAt(i))) continue;
    return false;
  }
  return true;
}

export function countCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        i++;
      }
    }
    count++;
  }
  return count;
}

export interface SourceValidationResult {
  ok: boolean;
  codePoints: number;
  utf16Length: number;
  errorCode?: 'EMPTY' | 'TOO_LONG';
  message?: string;
}

export function validateSourceInput(source: string): SourceValidationResult {
  const codePoints = countCodePoints(source);
  const utf16Length = source.length;

  if (utf16Length === 0 || isInvisibleOnly(source)) {
    return {
      ok: false,
      codePoints,
      utf16Length,
      errorCode: 'EMPTY',
      message: 'Please paste a client request with visible text before analysing.',
    };
  }

  if (codePoints > MAX_SOURCE_CODE_POINTS) {
    return {
      ok: false,
      codePoints,
      utf16Length,
      errorCode: 'TOO_LONG',
      message: `This message has ${codePoints.toLocaleString('en-US')} characters (code points), which exceeds the ${MAX_SOURCE_CODE_POINTS.toLocaleString('en-US')} limit. Shorten the text explicitly before analysing — BriefReady will never truncate it silently.`,
    };
  }

  return { ok: true, codePoints, utf16Length };
}

export function isValidSpan(span: Span, source: string, currentRevision: number): boolean {
  return (
    span.revision === currentRevision &&
    Number.isInteger(span.start) &&
    Number.isInteger(span.end) &&
    span.start >= 0 &&
    span.end > span.start &&
    span.end <= source.length
  );
}

export function sliceSpan(source: string, span: Span): string {
  if (span.start < 0 || span.end > source.length || span.end <= span.start) {
    return '';
  }
  return source.slice(span.start, span.end);
}

/**
 * Find the enclosing line/clause bounds [start, end) around a given span
 * using the verbatim source string.
 */
export function getEnclosingClause(source: string, span: Span): { start: number; end: number; text: string } {
  const len = source.length;
  let start = Math.max(0, Math.min(span.start, len));
  let end = Math.max(start, Math.min(span.end, len));

  while (start > 0) {
    const ch = source[start - 1];
    if (ch === '\n' || ch === '\r') break;
    if (ch === '.' || ch === '!' || ch === '?') {
      const prev = start >= 2 ? source[start - 2] : '';
      const next = start < len ? source[start] : '';
      // Avoid breaking on decimals like 4.50
      if (ch === '.' && prev && next && /\d/.test(prev) && /\d/.test(next)) {
        start--;
        continue;
      }
      break;
    }
    start--;
  }

  while (end < len) {
    const ch = source[end];
    if (ch === '\n' || ch === '\r') break;
    if (ch === '.' || ch === '!' || ch === '?') {
      const prev = end > 0 ? source[end - 1] : '';
      const next = end + 1 < len ? source[end + 1] : '';
      if (ch === '.' && prev && next && /\d/.test(prev) && /\d/.test(next)) {
        end++;
        continue;
      }
      end++;
      break;
    }
    end++;
  }

  // Trim leading spaces only from display bounds while preserving real offsets
  while (start < span.start && (source[start] === ' ' || source[start] === '\t')) {
    start++;
  }
  while (end > span.end && (source[end - 1] === ' ' || source[end - 1] === '\t')) {
    end--;
  }

  return { start, end, text: source.slice(start, end) };
}

/**
 * Normalize a token for dictionary lookup without altering source offsets.
 * Maps smart quotes/apostrophes to ASCII equivalents and lowercases.
 */
export function normalizeToken(raw: string): string {
  return raw
    .replace(/[\u2018\u2019\u201A\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F\u2033]/g, '"')
    .normalize('NFC')
    .toLowerCase();
}

/**
 * Canonical form of a topic subject for comparing subjects across decisions.
 */
export function canonicalSubject(subject: string): string {
  return normalizeToken(subject).replace(/[_-]+/g, ' ').replace(/\s+/g, ' ').trim();
}

/**
 * Check calendar validity strictly by components without Date rollover.
 */
export function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2200) return false;
  if (month < 1 || month > 12) return false;
  if (day < 1) return false;
  const isLeap = (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
  const daysInMonth = [31, isLeap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  const maxDay = daysInMonth[month - 1];
  return maxDay !== undefined && day <= maxDay;
}
