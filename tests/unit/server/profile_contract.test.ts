import { describe, expect, it } from 'vitest';
import type { ServerAiConfig } from '../../../server/ai/config';
import { routeHybridAnalysis } from '../../../server/ai/router';
import { buildUserPrompt, SYSTEM_PROMPT } from '../../../server/ai/prompt';
import { SERVER_PROFILES, resolveProfileDescriptor } from '../../../server/ai/profiles';
import { GEMINI_RESPONSE_SCHEMA, STRICT_JSON_SCHEMA } from '../../../server/ai/schema';
import {
  AnalyzeRequestSchema,
  HYBRID_SCHEMA_VERSION,
  ProviderCandidateSchema,
  type AnalyzeRequestPayload,
} from '../../../shared/analysis';
import { ALLOWED_FIELDS, ALLOWED_PHASES, ALLOWED_POLARITIES, MAX_GAPS, PROFILE_ALLOWLIST, PROVIDER_NAMES } from '../../../shared/contracts';
import generalRaw from '../../../src/profiles/general.json';
import websiteRaw from '../../../src/profiles/website.json';

const config: ServerAiConfig = {
  providers: {
    groq: { provider: 'groq', apiKey: 'gsk_test_fake', model: 'm', enabled: true },
    gemini: { provider: 'gemini', apiKey: '', model: 'm', enabled: false },
    openrouter: { provider: 'openrouter', apiKey: '', model: 'm', enabled: false },
  },
  allowedOrigins: [],
  dailyRequestCap: 100,
};

const payload = (profileVersion: string): AnalyzeRequestPayload => ({
  requestId: 'req_pv_1',
  profileId: 'website',
  profileVersion,
  schemaVersion: HYBRID_SCHEMA_VERSION,
  assist: true,
  source: 'Build a site.',
});

describe('server profile handling', () => {
  it('rejects an unsupported profile version gracefully without calling a provider or spending allowance', async () => {
    let calls = 0;
    const fetchFn = (async () => {
      calls++;
      return new Response('{}');
    }) as typeof fetch;
    const res = await routeHybridAnalysis(payload('9.9.9'), { config, fetchFn });
    expect(res.status).toBe('invalid_request');
    expect(res.diagnostics).toContain('UNSUPPORTED_PROFILE_VERSION');
    expect(res.candidates).toEqual([]);
    expect(calls).toBe(0);
  });

  it('accepts every allowlisted version and describes it compactly in the prompt', () => {
    for (const [id, versions] of Object.entries(PROFILE_ALLOWLIST)) {
      for (const v of versions) {
        const d = resolveProfileDescriptor(id, v);
        expect(d).not.toBeNull();
        const prompt = buildUserPrompt(d!, []);
        expect(prompt).toContain(`Profile: ${id} v${v}`);
        expect(prompt).toContain(d!.name);
        expect(prompt.length).toBeLessThan(1500);
      }
    }
    expect(resolveProfileDescriptor('website', '0.0.1')).toBeNull();
    expect(resolveProfileDescriptor('nope', '1.0.0')).toBeNull();
  });

  it('keeps the prompt rule that quotes and the final human approval stay mandatory', () => {
    expect(SYSTEM_PROMPT).toMatch(/verbatim/);
    const p = buildUserPrompt(resolveProfileDescriptor('general', '1.0.0')!, []);
    expect(p).toMatch(/reviewer approves/i);
  });

  it('server descriptors match the bundled client profiles', () => {
    for (const raw of [generalRaw, websiteRaw]) {
      const d = SERVER_PROFILES[raw.id as 'general' | 'website'];
      expect(d.version).toBe(raw.version);
      expect(d.name).toBe(raw.name);
      expect(d.topics).toEqual(raw.fields.map((f) => f.label));
    }
  });
});

describe('shared contract constants drive schemas', () => {
  it('provider schemas use the shared literal arrays', () => {
    const cand = STRICT_JSON_SCHEMA.properties.candidates.items.properties;
    expect(cand.field.enum).toEqual([...ALLOWED_FIELDS]);
    expect(cand.phase.enum).toEqual([...ALLOWED_PHASES]);
    expect(cand.polarity.enum).toEqual([...ALLOWED_POLARITIES]);
    expect(GEMINI_RESPONSE_SCHEMA.properties.candidates.items.properties.field.enum).toEqual([...ALLOWED_FIELDS]);
  });

  it('runtime validators accept exactly the shared values', () => {
    const base = { subject: 's', value: 'v', segmentId: 0, quote: 'q', question: '' };
    for (const field of ALLOWED_FIELDS) {
      expect(ProviderCandidateSchema.safeParse({ ...base, field, phase: 'launch', polarity: 'included' }).success).toBe(true);
    }
    expect(ProviderCandidateSchema.safeParse({ ...base, field: 'other', phase: 'launch', polarity: 'included' }).success).toBe(false);
    for (const profileId of Object.keys(PROFILE_ALLOWLIST)) {
      expect(AnalyzeRequestSchema.safeParse({ ...payload('1.0.0'), profileId }).success).toBe(true);
    }
    expect(PROVIDER_NAMES).toEqual(['groq', 'gemini', 'openrouter']);
    expect(MAX_GAPS).toBe(12);
  });
});
