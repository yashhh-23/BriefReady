import { PROFILE_ALLOWLIST, type SupportedProfileId } from '../../shared/contracts.js';

/**
 * Compact, server-controlled description of a review profile. Only these fixed strings reach the model;
 * nothing from the client request (other than the segmented message itself) is interpolated into the prompt.
 * A test compares each descriptor with the bundled client profile so the two cannot drift apart silently.
 */
export interface ServerProfileDescriptor {
  id: SupportedProfileId;
  version: string;
  name: string;
  focus: string;
  /** Labels of the topics the reviewer checks for this profile. */
  topics: readonly string[];
}

export const SERVER_PROFILES: Record<SupportedProfileId, ServerProfileDescriptor> = {
  general: {
    id: 'general',
    version: '1.0.0',
    name: 'General project',
    focus: 'logos, brochures, documents and other non-website requests',
    topics: ['Deliverable', 'File formats', 'Delivery date', 'Acceptance criteria'],
  },
  website: {
    id: 'website',
    version: '1.0.0',
    name: 'Website & landing page',
    focus: 'websites, landing pages, redesigns and web features with content ownership',
    topics: [
      'Deliverable',
      'Page scope',
      'Page list',
      'Key functionality',
      'Content provider',
      'Menu provider',
      'Copy provider',
      'Launch date',
      'Acceptance criteria',
    ],
  },
};

/**
 * Resolve a requested profile and version against the allowlist. Returns null for an unknown ID or an
 * unsupported version so the caller can reject the request without contacting a provider.
 */
export function resolveProfileDescriptor(id: string, version: string): ServerProfileDescriptor | null {
  if (!Object.prototype.hasOwnProperty.call(PROFILE_ALLOWLIST, id)) return null;
  const known = PROFILE_ALLOWLIST[id as SupportedProfileId] as readonly string[];
  if (!known.includes(version)) return null;
  const descriptor = SERVER_PROFILES[id as SupportedProfileId];
  return descriptor.version === version ? descriptor : null;
}
