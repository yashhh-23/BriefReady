import { z } from 'zod';

export const HYBRID_SCHEMA_VERSION = '1.0';
export const MAX_REQUEST_BYTES = 96 * 1024; // 96 KiB leaves headroom for JSON escaping
export const MAX_CODE_POINTS = 10_000;
export const MAX_PROVIDER_SUGGESTIONS = 32;
export const MAX_QUOTE_UTF16 = 240;
export const MAX_VALUE_UTF16 = 160;
export const MAX_QUESTION_UTF16 = 200;

export const ProviderNameSchema = z.enum(['groq', 'gemini', 'openrouter']);
export type ProviderName = z.infer<typeof ProviderNameSchema>;

export const AllowedFieldSchema = z.enum([
  'deliverable',
  'feature',
  'page_scope',
  'page_count',
  'ownership',
  'date',
  'budget',
  'price',
  'acceptance',
  'design_direction',
  'timing_flexible',
  'optional_scope',
  'exclusion',
]);

export const AllowedPhaseSchema = z.enum(['launch', 'phase_two', 'later', 'delivery']);
export const AllowedPolaritySchema = z.enum(['included', 'excluded', 'unclear']);

export const AnalyzeRequestSchema = z
  .object({
    requestId: z.string().min(1).max(80).regex(/^[A-Za-z0-9_-]+$/),
    profileId: z.enum(['general', 'website']),
    profileVersion: z.string().min(1).max(32),
    schemaVersion: z.literal(HYBRID_SCHEMA_VERSION),
    assist: z.literal(true),
    source: z.string().min(1),
  })
  .strict();

export type AnalyzeRequestPayload = z.infer<typeof AnalyzeRequestSchema>;

export const ProviderCandidateSchema = z
  .object({
    field: AllowedFieldSchema,
    subject: z.string().min(1).max(64),
    phase: AllowedPhaseSchema,
    polarity: AllowedPolaritySchema,
    value: z.string().min(1).max(MAX_VALUE_UTF16),
    segmentId: z.number().int().nonnegative(),
    quote: z.string().min(1).max(MAX_QUOTE_UTF16),
    question: z.string().max(MAX_QUESTION_UTF16),
  })
  .strict();

export type ProviderCandidate = z.infer<typeof ProviderCandidateSchema>;

export const ProviderGapSchema = z
  .object({
    field: AllowedFieldSchema,
    subject: z.string().min(1).max(64),
    phase: AllowedPhaseSchema,
    reason: z.string().min(1).max(200),
    question: z.string().min(1).max(MAX_QUESTION_UTF16),
  })
  .strict();

export type ProviderGap = z.infer<typeof ProviderGapSchema>;

export const ProviderStructuredOutputSchema = z
  .object({
    candidates: z.array(ProviderCandidateSchema).max(MAX_PROVIDER_SUGGESTIONS),
    gaps: z.array(ProviderGapSchema).max(12),
  })
  .strict();

export type ProviderStructuredOutput = z.infer<typeof ProviderStructuredOutputSchema>;

export const AnalyzeResponseStatusSchema = z.enum([
  'ok',
  'partial',
  'unavailable',
  'policy_blocked',
  'rate_limited',
  'unconfigured',
  'invalid_request',
]);

export type AnalyzeResponseStatus = z.infer<typeof AnalyzeResponseStatusSchema>;

export const AnalyzeResponseSchema = z
  .object({
    requestId: z.string(),
    schemaVersion: z.literal(HYBRID_SCHEMA_VERSION),
    status: AnalyzeResponseStatusSchema,
    provider: ProviderNameSchema.nullable(),
    candidates: z.array(ProviderCandidateSchema).max(MAX_PROVIDER_SUGGESTIONS),
    gaps: z.array(ProviderGapSchema).max(12),
    diagnostics: z.array(z.string().max(80)).max(16),
    partialCoverage: z.boolean(),
  })
  .strict();

export type AnalyzeResponsePayload = z.infer<typeof AnalyzeResponseSchema>;

export interface SourceSegment {
  segmentId: number;
  start: number;
  end: number;
  text: string;
  continuation?: boolean;
}

const MAX_SEGMENT_CHARS = 480;

/**
 * Deterministic source segmentation shared identically between browser verifier
 * and server prompt builder so segmentId -> UTF-16 base offset always matches.
 */
export function buildSourceSegments(source: string): SourceSegment[] {
  const segments: SourceSegment[] = [];
  let lineStart = 0;
  let id = 0;

  const pushChunk = (start: number, end: number, continuation: boolean) => {
    if (end <= start) return;
    segments.push({
      segmentId: id++,
      start,
      end,
      text: source.slice(start, end),
      ...(continuation ? { continuation: true } : {}),
    });
  };

  const pushLine = (start: number, end: number) => {
    if (end <= start) return;
    const len = end - start;
    if (len <= MAX_SEGMENT_CHARS) {
      pushChunk(start, end, false);
      return;
    }
    let cursor = start;
    let isCont = false;
    while (cursor < end) {
      let chunkEnd = Math.min(cursor + MAX_SEGMENT_CHARS, end);
      if (chunkEnd < end) {
        const lastSpace = source.lastIndexOf(' ', chunkEnd);
        if (lastSpace > cursor + 100) {
          chunkEnd = lastSpace + 1;
        }
      }
      pushChunk(cursor, chunkEnd, isCont);
      cursor = chunkEnd;
      isCont = true;
    }
  };

  for (let i = 0; i < source.length; i++) {
    const ch = source[i];
    if (ch === '\r' || ch === '\n') {
      if (i > lineStart) {
        pushLine(lineStart, i);
      }
      if (ch === '\r' && i + 1 < source.length && source[i + 1] === '\n') {
        i++;
      }
      lineStart = i + 1;
    }
  }
  if (lineStart < source.length) {
    pushLine(lineStart, source.length);
  }
  return segments;
}

export function countUnicodeCodePoints(text: string): number {
  let count = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) i++;
    }
    count++;
  }
  return count;
}

const INVISIBLE_CPS = new Set([
  0x00a0, 0x00ad, 0x034f, 0x061c, 0x115f, 0x1160, 0x17b4, 0x17b5, 0x180e, 0x200b,
  0x200c, 0x200d, 0x2028, 0x2029, 0x2060, 0x3164, 0xfeff, 0xffa0,
]);

export function isBlankOrInvisible(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    if (/\s/.test(text[i]!)) continue;
    if (INVISIBLE_CPS.has(text.charCodeAt(i))) continue;
    return false;
  }
  return true;
}
