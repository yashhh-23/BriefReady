import type { SegmenterAdapter, SentenceSegment } from '../domain/types';

/**
 * Split source into lines preserving exact half-open UTF-16 offsets across LF, CRLF, and CR.
 * Never trims or normalizes the stored source string.
 */
export function splitLinesWithOffsets(source: string): Array<{ text: string; start: number; end: number; lineIndex: number }> {
  const lines: Array<{ text: string; start: number; end: number; lineIndex: number }> = [];
  let start = 0;
  let lineIndex = 0;

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\r' || ch === '\n') {
      if (i > start) {
        lines.push({ text: source.slice(start, i), start, end: i, lineIndex });
      }
      if (ch === '\r' && i + 1 < source.length && source[i + 1] === '\n') {
        i++;
      }
      start = i + 1;
      lineIndex++;
    }
  }

  if (start < source.length) {
    lines.push({ text: source.slice(start), start, end: source.length, lineIndex });
  }

  return lines;
}

/**
 * Segment source into sentences using the injected SegmenterAdapter, preserving raw UTF-16 offsets.
 * Strips bullet/numbered-list prefix offsets only at the start of a list item while retaining
 * exact positions in the original string.
 */
export function segmentSource(source: string, adapter: SegmenterAdapter): SentenceSegment[] {
  const lines = splitLinesWithOffsets(source);
  const sentences: SentenceSegment[] = [];

  for (const line of lines) {
    if (line.text.trim().length === 0) continue;

    // Handle bullet or numbered list lines as standalone segments (keeps offsets exact).
    const bulletMatch = /^(\s*(?:[-*•–—]|\d+[.)])\s+)/.exec(line.text);
    if (bulletMatch && bulletMatch[1]) {
      const prefixLen = bulletMatch[1].length;
      const bodyStart = line.start + prefixLen;
      const bodyEnd = line.end;
      let trimmedEnd = bodyEnd;
      while (trimmedEnd > bodyStart && (source[trimmedEnd - 1] === ' ' || source[trimmedEnd - 1] === '\t')) {
        trimmedEnd--;
      }
      if (trimmedEnd > bodyStart) {
        sentences.push({
          text: source.slice(bodyStart, trimmedEnd),
          start: bodyStart,
          end: trimmedEnd,
          lineIndex: line.lineIndex,
        });
      }
      continue;
    }

    const lineSentences = adapter.segmentSentences(line.text, line.start, line.lineIndex);
    for (const seg of lineSentences) {
      if (seg.text.trim().length === 0) continue;
      sentences.push(seg);
    }
  }

  return sentences;
}
