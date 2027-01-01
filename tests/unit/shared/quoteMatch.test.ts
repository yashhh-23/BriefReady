import { describe, expect, it } from 'vitest';
import { createQuoteMatcher, matchQuote } from '../../../shared/quoteMatch';

describe('shared quote matching', () => {
  it('prefers an exact unique match and reports original offsets', () => {
    const text = 'Build a site. Add a map to it.';
    const r = matchQuote(text, 'Add a map');
    expect(r).toEqual({ status: 'found', kind: 'exact', start: 14, end: 23 });
  });

  it('treats several exact occurrences as ambiguous, never picking the first', () => {
    expect(matchQuote('Add a map. Add a map.', 'Add a map')).toEqual({ status: 'ambiguous' });
  });

  it('does not fall back to normalization when the exact text is ambiguous', () => {
    expect(matchQuote('Add a map. Add a map.', 'Add  a map')).toEqual({ status: 'ambiguous' });
  });

  it('rejects absent quotes and empty quotes', () => {
    expect(matchQuote('Build a site.', 'Add live chat')).toEqual({ status: 'absent' });
    expect(matchQuote('Build a site.', '   ')).toEqual({ status: 'absent' });
  });

  it('collapses whitespace and maps back to the exact original substring', () => {
    const text = 'We need  a   table\u00a0reservation widget today.';
    const r = matchQuote(text, 'a table reservation widget');
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.kind).toBe('normalized');
    expect(text.slice(r.start, r.end)).toBe('a   table\u00a0reservation widget');
  });

  it('matches typographic quote variants in either direction', () => {
    const text = 'The client said \u201cdon\u2019t add payments\u201d at launch.';
    const r = matchQuote(text, '"don\'t add payments"');
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(r.kind).toBe('normalized');
    expect(text.slice(r.start, r.end)).toBe('\u201cdon\u2019t add payments\u201d');

    const plain = `He said "it's fine".`;
    const r2 = matchQuote(plain, '\u201cit\u2019s fine\u201d');
    expect(r2.status).toBe('found');
  });

  it('matches NFC and NFD forms of the same text', () => {
    const text = 'Caf\u0065\u0301 menu page'; // NFD
    const r = matchQuote(text, 'Caf\u00e9 menu');
    expect(r.status).toBe('found');
    if (r.status !== 'found') return;
    expect(text.slice(r.start, r.end)).toBe('Caf\u0065\u0301 menu');
  });

  it('reports ambiguity when a normalized quote occurs more than once', () => {
    expect(matchQuote('Add  a map. Add a  map.', 'Add a map')).toEqual({ status: 'ambiguous' });
  });

  it('never matches by similarity: dashes, case and word changes are not allowed', () => {
    expect(matchQuote('Budget is 1\u20132 lakh.', 'Budget is 1-2 lakh')).toEqual({ status: 'absent' });
    expect(matchQuote('Add a Map.', 'add a map')).toEqual({ status: 'absent' });
    expect(matchQuote('Add a map page.', 'Add the map')).toEqual({ status: 'absent' });
  });

  it('builds the normalized form once per segment and only when exact matching fails', () => {
    const matcher = createQuoteMatcher();
    const seg = { segmentId: 0, text: 'Add  a map. Then a   blog.' };
    expect(matcher.match(seg, 'Then a   blog').status).toBe('found');
    expect(matcher.stats().normalizedSegments).toBe(0);
    matcher.match(seg, 'Add a map');
    matcher.match(seg, 'Then a blog');
    expect(matcher.stats().normalizedSegments).toBe(1);
    expect(createQuoteMatcher().stats().normalizedSegments).toBe(0);
  });
});
