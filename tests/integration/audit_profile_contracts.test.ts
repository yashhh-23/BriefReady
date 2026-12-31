import { describe, expect, it } from 'vitest';
import { createIntlSegmenter } from '../../src/adapters/segmentation';
import type { ProfileId, ReviewProfile } from '../../src/domain/types';
import { analyzeRequest } from '../../src/engine/analyze';
import { formatOutput } from '../../src/outputs/format';
import { loadProfile, validateProfile } from '../../src/profiles/schema';
import { getProfileVersion, PROFILE_REGISTRY } from '../../src/profiles/registry';
import type { ReviewState } from '../../src/review/actions';
import { createInitialReviewState, reviewReducer } from '../../src/review/reducer';
import { MAX_CODE_POINTS, MAX_GAPS, PROFILE_ALLOWLIST } from '../../shared/contracts';
import { MAX_SOURCE_CODE_POINTS } from '../../src/domain/types';

const seg = createIntlSegmenter();

function profileOf(id: ProfileId): ReviewProfile {
  const loaded = loadProfile(id);
  if (!loaded.ok) throw new Error('profile');
  return loaded.profile;
}

function run(source: string, profile: ReviewProfile) {
  return analyzeRequest({ source, revision: 1, profile, segmenter: seg });
}

function stateOf(source: string, profile: ReviewProfile): ReviewState {
  const res = run(source, profile);
  return reviewReducer(createInitialReviewState(1), {
    type: 'ANALYZE_COMMIT',
    sessionId: 1,
    source,
    result: res,
    nextSeq: res.decisions.length,
  });
}

const questions = (s: ReviewState) => formatOutput(s, 'questions').text;
const fieldDecisions = (source: string, id: ProfileId, field: string) =>
  run(source, profileOf(id)).decisions.filter((d) => d.finding.topic.field === field);

describe('audit 1.4: profile questions reach the client text', () => {
  it('uses the General profile acceptance question for a logo', () => {
    const text = questions(stateOf('Design a logo.', profileOf('general')));
    expect(text).toContain('What will you check before approving the final work?');
    expect(text).not.toContain('before approving it?');
  });

  it('reflects a changed question in an in-memory Website profile', () => {
    const base = JSON.parse(JSON.stringify(profileOf('website')));
    const changed = base.fields.map((f: { topicKey: string }) =>
      f.topicKey === 'acceptance' ? { ...f, question: 'How will you sign this site off?' } : f,
    );
    const v = validateProfile({ ...base, fields: changed }, 'website');
    if (!v.ok) throw new Error('invalid');
    const text = questions(stateOf('Build a website.', v.profile));
    expect(text).toContain('How will you sign this site off?');
    // The shipped profile is unaffected.
    expect(questions(stateOf('Build a website.', profileOf('website')))).not.toContain('How will you sign this site off?');
  });

  it('keeps a reviewer override over the profile question', () => {
    let s = stateOf('Design a logo.', profileOf('general'));
    const gap = s.orderedIds.map((id) => s.byId[id]!).find((d) => d.finding.topic.field === 'acceptance')!;
    s = reviewReducer(s, { type: 'EDIT_QUESTION', sessionId: 1, decisionId: gap.id, text: 'Who signs off?' });
    const text = questions(s);
    expect(text).toContain('Who signs off?');
    expect(text).not.toContain('approving the final work');
  });
});

describe('audit 1.5: deliverable aliases and verb/object rule', () => {
  it.each([
    ['Build an online store.', 'website', 'online store'],
    ['Create an annual report.', 'general', 'annual report'],
    ['Design a business card.', 'general', 'business card'],
  ] as const)('recognizes %s', (source, id, quote) => {
    const ds = fieldDecisions(source, id, 'deliverable');
    expect(ds).toHaveLength(1);
    const d = ds[0]!;
    expect(d.finding.kind).toBe('confirmed');
    const ref = d.finding.kind === 'missing' ? null : d.finding.refs[0]!;
    expect(source.slice(ref!.start, ref!.end).toLowerCase()).toBe(quote);
    const res = run(source, profileOf(id));
    expect(res.decisions.some((x) => x.finding.kind === 'missing' && x.finding.topic.field === 'deliverable')).toBe(false);
  });

  it('marks an unfamiliar object for review, anchored to the real words', () => {
    const source = 'Create a wedding invitation suite.';
    const ds = fieldDecisions(source, 'general', 'deliverable');
    expect(ds).toHaveLength(1);
    const f = ds[0]!.finding;
    expect(f.kind).toBe('unclear');
    if (f.kind === 'unclear') {
      expect(source.slice(f.refs[0]!.start, f.refs[0]!.end)).toBe('wedding invitation suite');
    }
  });

  it('does not invent a deliverable from a known feature or from owned things', () => {
    expect(fieldDecisions('Build a website with a map.', 'website', 'deliverable').every((d) => d.finding.kind === 'confirmed')).toBe(true);
  });
});

describe('audit 1.5: named page lists', () => {
  const pageGaps = (source: string) =>
    run(source, profileOf('website')).decisions.filter((d) => d.finding.topic.field === 'page_scope');

  it('does not ask which pages when the count and names agree', () => {
    expect(pageGaps('We need 3 pages for a website: Home, About and Contact.')).toHaveLength(0);
  });

  it('asks for the remaining page when two names are given for three pages', () => {
    const gaps = pageGaps('We need 3 pages for a website: Home and About.');
    expect(gaps).toHaveLength(1);
    const state = stateOf('We need 3 pages for a website: Home and About.', profileOf('website'));
    const text = questions(state);
    expect(text).toMatch(/remaining page/i);
    expect(text).toContain('Home');
    expect(text).toContain('About');
  });

  it('still asks for the list when no names are given', () => {
    expect(pageGaps('Build a website with 3 pages.')).toHaveLength(1);
  });
});

describe('audit 1.4: vocabulary config is authoritative or removed', () => {
  it('no longer accepts unused vocabulary settings in a profile', () => {
    const p = profileOf('website') as unknown as { dictionaries: Record<string, unknown> };
    for (const key of ['currencies', 'abbreviations', 'launchTerms']) {
      expect(key in p.dictionaries).toBe(false);
    }
  });
});

describe('audit section 2: registry and shared contracts', () => {
  it('derives the profile version from the validated profile', () => {
    for (const entry of PROFILE_REGISTRY) {
      expect(getProfileVersion(entry.id)).toBe(profileOf(entry.id).version);
    }
    expect(PROFILE_REGISTRY.map((e) => e.id).sort()).toEqual(Object.keys(PROFILE_ALLOWLIST).sort());
  });

  it('every bundled profile version is on the shared allowlist', () => {
    for (const entry of PROFILE_REGISTRY) {
      expect(PROFILE_ALLOWLIST[entry.id]).toContain(getProfileVersion(entry.id));
    }
  });

  it('exports each limit once', () => {
    expect(MAX_SOURCE_CODE_POINTS).toBe(MAX_CODE_POINTS);
    expect(MAX_GAPS).toBe(12);
  });
});
