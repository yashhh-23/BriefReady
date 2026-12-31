/**
 * Browser-safe contract constants shared by the client, the API route and the provider schemas.
 * Keep this file free of imports so both bundles can use it. Each value is defined once here.
 */

/** Maximum client message length, counted in Unicode code points. Enforced in the browser and again on the server. */
export const MAX_CODE_POINTS = 10_000;
/** Maximum candidate rows accepted from one provider response. */
export const MAX_PROVIDER_SUGGESTIONS = 32;
/** Maximum gap rows accepted from one provider response. */
export const MAX_GAPS = 12;

/** Providers in fallback order: Groq, then Gemini, then OpenRouter. */
export const PROVIDER_NAMES = ['groq', 'gemini', 'openrouter'] as const;

export const ALLOWED_FIELDS = [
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
] as const;

export const ALLOWED_PHASES = ['launch', 'phase_two', 'later', 'delivery'] as const;
export const ALLOWED_POLARITIES = ['included', 'excluded', 'unclear'] as const;

/**
 * Profile IDs and the versions the server accepts. The server never trusts a client-supplied version string:
 * a version not listed here is rejected before any provider is called. Add a version here when a profile changes.
 */
export const PROFILE_ALLOWLIST = {
  general: ['1.0.0'],
  website: ['1.0.0'],
} as const satisfies Record<string, readonly string[]>;

export type SupportedProfileId = keyof typeof PROFILE_ALLOWLIST;
export const SUPPORTED_PROFILE_IDS = Object.keys(PROFILE_ALLOWLIST) as [SupportedProfileId, ...SupportedProfileId[]];
