import { z } from 'zod';
import type { ProfileId, ReviewProfile } from '../domain/types';
import generalRaw from './general.json';
import websiteRaw from './website.json';

const QuestionCategorySchema = z.enum([
  'scope',
  'dependencies',
  'timing',
  'acceptance',
  'preferences',
]);

const ProfileFieldSchema = z.object({
  topicKey: z.string().min(1),
  field: z.string().min(1),
  subject: z.string().min(1),
  phase: z.string().min(1),
  label: z.string().min(1),
  category: QuestionCategorySchema,
  question: z.string().min(1),
  missingReason: z.string().min(1),
  requiredWhen: z.enum([
    'always',
    'site_request',
    'site_needs_scope',
    'site_needs_action',
    'site_needs_content',
    'has_menu',
    'has_copy',
    'has_photos',
    'has_logo',
    'has_assets',
    'deliverable_known',
  ]),
  skipIfTopics: z.array(z.string()).optional(),
  skipIfExcluded: z.array(z.string()).optional(),
  skipIfSinglePage: z.boolean().optional(),
  order: z.number().int().nonnegative(),
});

const ProfileDictionariesSchema = z.object({
  requestVerbs: z.array(z.string()),
  exclusionTerms: z.array(z.string()),
  contrastTerms: z.array(z.string()),
  conditionalTerms: z.array(z.string()),
  uncertainTerms: z.array(z.string()),
  vagueAdjectives: z.array(z.string()),
  relativeTimeTerms: z.array(z.string()),
  flexibleTimeTerms: z.array(z.string()),
  singlePageTerms: z.array(z.string()),
  siteIndicatorTerms: z.array(z.string()),
  nonSiteIndicatorTerms: z.array(z.string()),
  knownFeatures: z.record(z.string(), z.string()),
  assetTerms: z.record(z.string(), z.string()),
  units: z.array(z.string()),
  deliverableAliases: z.record(z.string(), z.object({ subject: z.string().min(1), site: z.boolean() })),
  phaseTwoTerms: z.array(z.string()),
  nonEnglishHints: z.array(z.string()),
  promptInjectionHints: z.array(z.string()),
  speakerLabels: z.array(z.string()),
  acceptanceTerms: z.array(z.string()),
});

const ReviewProfileSchema = z.object({
  id: z.enum(['general', 'website']),
  version: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
  fields: z.array(ProfileFieldSchema),
  dictionaries: ProfileDictionariesSchema,
});

export interface ProfileLoadResult {
  ok: true;
  profile: ReviewProfile;
}

export interface ProfileLoadError {
  ok: false;
  profileId: ProfileId;
  code: 'PROFILE_VALIDATION_FAILED';
  message: string;
}

export function validateProfile(raw: unknown, expectedId: ProfileId): ProfileLoadResult | ProfileLoadError {
  const parsed = ReviewProfileSchema.safeParse(raw);
  if (!parsed.success) {
    return {
      ok: false,
      profileId: expectedId,
      code: 'PROFILE_VALIDATION_FAILED',
      message: `Profile "${expectedId}" failed validation. Manual review remains available; no substitute profile was applied.`,
    };
  }
  if (parsed.data.id !== expectedId) {
    return {
      ok: false,
      profileId: expectedId,
      code: 'PROFILE_VALIDATION_FAILED',
      message: `Profile ID mismatch (expected "${expectedId}", got "${parsed.data.id}").`,
    };
  }
  return { ok: true, profile: parsed.data as ReviewProfile };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const v of Object.values(value)) deepFreeze(v);
  }
  return value;
}

const loadedProfiles = new Map<ProfileId, ProfileLoadResult>();

/**
 * Validate and freeze each bundled profile once. The same frozen object is returned on every call, so tables compiled
 * for it (keyed by object identity) are reused, and nothing can mutate a profile after it was compiled.
 * To analyse with a changed profile, validate a modified copy with {@link validateProfile}; it is a new object.
 */
export function loadProfile(id: ProfileId): ProfileLoadResult | ProfileLoadError {
  const cached = loadedProfiles.get(id);
  if (cached) return cached;
  const raw = id === 'website' ? websiteRaw : generalRaw;
  const result = validateProfile(raw, id);
  if (result.ok) {
    deepFreeze(result.profile);
    loadedProfiles.set(id, result);
  }
  return result;
}
