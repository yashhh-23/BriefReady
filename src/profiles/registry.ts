import type { ProfileId } from '../domain/types';
import { loadProfile } from './schema';

export interface ProfileRegistryEntry {
  id: ProfileId;
  label: string;
}

/** Profiles the picker offers, in display order. A test checks the IDs against the shared allowlist. */
export const PROFILE_REGISTRY: readonly ProfileRegistryEntry[] = [
  { id: 'website', label: 'Website' },
  { id: 'general', label: 'General' },
];

/** Version of the validated bundled profile, or null if it failed validation. Never a hard-coded string. */
export function getProfileVersion(id: ProfileId): string | null {
  const loaded = loadProfile(id);
  return loaded.ok ? loaded.profile.version : null;
}

/** Sample request metadata: which profile the café example runs under. */
export const SAMPLE_PROFILE_ID: ProfileId = 'website';
