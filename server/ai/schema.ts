import {
  MAX_PROVIDER_SUGGESTIONS,
  MAX_QUESTION_UTF16,
  MAX_QUOTE_UTF16,
  MAX_VALUE_UTF16,
} from '../../shared/analysis';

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
 * Every object field is required and additionalProperties is false.
 */
export const STRICT_JSON_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['candidates', 'gaps'],
  properties: {
    candidates: {
      type: 'array',
      maxItems: MAX_PROVIDER_SUGGESTIONS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'subject', 'phase', 'polarity', 'value', 'segmentId', 'quote', 'question'],
        properties: {
          field: { type: 'string', enum: ALLOWED_FIELDS },
          subject: { type: 'string', minLength: 1, maxLength: 64 },
          phase: { type: 'string', enum: ALLOWED_PHASES },
          polarity: { type: 'string', enum: ALLOWED_POLARITY },
          value: { type: 'string', minLength: 1, maxLength: MAX_VALUE_UTF16 },
          segmentId: { type: 'integer', minimum: 0 },
          quote: { type: 'string', minLength: 1, maxLength: MAX_QUOTE_UTF16 },
          question: { type: 'string', maxLength: MAX_QUESTION_UTF16 },
        },
      },
    },
    gaps: {
      type: 'array',
      maxItems: 12,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['field', 'subject', 'phase', 'reason', 'question'],
        properties: {
          field: { type: 'string', enum: ALLOWED_FIELDS },
          subject: { type: 'string', minLength: 1, maxLength: 64 },
          phase: { type: 'string', enum: ALLOWED_PHASES },
          reason: { type: 'string', minLength: 1, maxLength: 200 },
          question: { type: 'string', minLength: 1, maxLength: MAX_QUESTION_UTF16 },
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
