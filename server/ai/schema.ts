const ALLOWED_FIELDS = [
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
];

const ALLOWED_PHASES = ['launch', 'phase_two', 'later', 'delivery'];
const ALLOWED_POLARITY = ['included', 'excluded', 'unclear'];

/**
 * Strict JSON Schema used for Groq and OpenRouter structured outputs.
 * Keeps only widely supported strict-mode keywords (Zod still enforces exact
 * minLength, maxLength, maxItems, and minimum server-side).
 */
export const STRICT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates', 'gaps'],
  properties: {
    candidates: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'subject', 'phase', 'polarity', 'value', 'segmentId', 'quote', 'question'],
        properties: {
          field: { type: 'string', enum: ALLOWED_FIELDS },
          subject: { type: 'string' },
          phase: { type: 'string', enum: ALLOWED_PHASES },
          polarity: { type: 'string', enum: ALLOWED_POLARITY },
          value: { type: 'string' },
          segmentId: { type: 'integer' },
          quote: { type: 'string' },
          question: { type: 'string' },
        },
      },
    },
    gaps: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'subject', 'phase', 'reason', 'question'],
        properties: {
          field: { type: 'string', enum: ALLOWED_FIELDS },
          subject: { type: 'string' },
          phase: { type: 'string', enum: ALLOWED_PHASES },
          reason: { type: 'string' },
          question: { type: 'string' },
        },
      },
    },
  },
} as const;

/**
 * Gemini responseSchema subset (uses uppercase type names and no additionalProperties).
 */
export const GEMINI_RESPONSE_SCHEMA = {
  type: 'OBJECT',
  required: ['candidates', 'gaps'],
  properties: {
    candidates: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['field', 'subject', 'phase', 'polarity', 'value', 'segmentId', 'quote', 'question'],
        properties: {
          field: { type: 'STRING', enum: ALLOWED_FIELDS },
          subject: { type: 'STRING' },
          phase: { type: 'STRING', enum: ALLOWED_PHASES },
          polarity: { type: 'STRING', enum: ALLOWED_POLARITY },
          value: { type: 'STRING' },
          segmentId: { type: 'INTEGER' },
          quote: { type: 'STRING' },
          question: { type: 'STRING' },
        },
      },
    },
    gaps: {
      type: 'ARRAY',
      items: {
        type: 'OBJECT',
        required: ['field', 'subject', 'phase', 'reason', 'question'],
        properties: {
          field: { type: 'STRING', enum: ALLOWED_FIELDS },
          subject: { type: 'STRING' },
          phase: { type: 'STRING', enum: ALLOWED_PHASES },
          reason: { type: 'STRING' },
          question: { type: 'STRING' },
        },
      },
    },
  },
} as const;
