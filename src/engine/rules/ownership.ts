import { normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile } from '../../domain/types';
import { topicPhaseOf } from '../../domain/phase';
import type { Clause } from './polarity';

const ACTOR_RE_SRC =
  String.raw`(we(?:\s*['\u2019\u2018]\s*ll|\s+will)?|i(?:\s*['\u2019\u2018]\s*ll|\s+will)?|you(?:\s*['\u2019\u2018]\s*ll|\s+will)?|the\s+client\s+will)\s+(send|supply|provide|create|deliver|write|shoot|prepare|build|design)\s+`;
// "We already have a logo", "We've got the photos", "Our logo is ready": the asset exists, nobody has to make it.
const EXISTING_RE_SRC =
  String.raw`\b(?:we|i)(?:\s*['\u2019\u2018]\s*ve|\s+have|\s+already\s+have|\s+got|\s+own)(?:\s+already)?(?:\s+got)?\s+`;
const DETERMINER_SRC = String.raw`(?:the\s+|our\s+|my\s+|your\s+|an?\s+|some\s+|all\s+(?:the\s+|our\s+)?|existing\s+)*`;

export interface AssetObjectSpan {
  start: number;
  end: number;
  /** Start of the whole statement ('We will provide ...'), used as evidence start. */
  headStart: number;
  asset: string;
  actor: 'Client' | 'Builder' | 'Existing';
  verb: string;
}

function buildAssetList(dict: ReviewProfile['dictionaries']): string {
  const keys = Object.keys(dict.assetTerms)
    .concat(['final artwork', 'brand assets', 'images'])
    .sort((a, b) => b.length - a.length)
    .map((k) => k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
  return Array.from(new Set(keys)).join('|');
}

/**
 * Find asset objects named by an ownership verb ("We will provide the logo and photos") or by an
 * existing-asset statement ("We already have a logo"). Coordinated objects ("logo and photos", "logo, photos and copy")
 * under one verb are all returned. These spans are dependencies, not work to create, so deliverable matching skips them.
 */
export function findAssetObjectSpans(text: string, offset: number, dict: ReviewProfile['dictionaries']): AssetObjectSpan[] {
  const assets = buildAssetList(dict);
  const item = String.raw`${DETERMINER_SRC}(${assets})(?![A-Za-z0-9])`;
  const spans: AssetObjectSpan[] = [];

  const collect = (headRe: RegExp, kind: (m: RegExpExecArray) => { actor: AssetObjectSpan['actor']; verb: string }) => {
    headRe.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = headRe.exec(text)) !== null) {
      const { actor, verb } = kind(m);
      const listStart = m.index + m[0].length;
      const itemRe = new RegExp(String.raw`^\s*(?:,\s*(?:and\s+)?|\band\b\s*|&\s*)?${item}`, 'i');
      const firstRe = new RegExp(String.raw`^${item}`, 'i');
      let pos = listStart;
      let cur = firstRe.exec(text.slice(pos));
      while (cur) {
        const matchedText = cur[0];
        const rawAsset = normalizeToken(cur[1]!);
        const objStart = pos + matchedText.toLowerCase().lastIndexOf(cur[1]!.toLowerCase());
        spans.push({
          start: offset + objStart,
          end: offset + pos + matchedText.length,
          headStart: offset + m.index,
          asset: dict.assetTerms[rawAsset] ?? rawAsset,
          actor,
          verb,
        });
        pos += matchedText.length;
        cur = itemRe.exec(text.slice(pos));
        if (cur && cur[0].length === 0) break;
      }
    }
  };

  collect(new RegExp(ACTOR_RE_SRC, 'gi'), (m) => ({
    actor: normalizeToken(m[1]!).startsWith('you') ? 'Builder' : 'Client',
    verb: normalizeToken(m[2]!),
  }));
  collect(new RegExp(EXISTING_RE_SRC, 'gi'), () => ({ actor: 'Existing', verb: 'have' }));
  return spans;
}

/**
 * Extract responsibility bindings (actor + action + asset) and explicit acceptance criteria.
 * Speaker-prefixed lines (e.g. "Client: I will send..." / "Agency: I will send...") are flagged
 * unclear so conflicting forwarded voices are never silently merged.
 */
export function extractOwnershipCandidates(
  clause: Clause,
  profile: ReviewProfile,
  revision: number,
  skipUntrusted: boolean,
): CandidateFinding[] {
  const candidates: CandidateFinding[] = [];
  if (skipUntrusted || clause.polarity === 'excluded') return candidates;

  const dict = profile.dictionaries;
  const norm = normalizeToken(clause.text);

  // Forwarded speaker attribution — never merge across speakers or auto-confirm.
  if (clause.speakerPrefix) {
    const assetKeys = Object.keys(dict.assetTerms).sort((a, b) => b.length - a.length);
    let asset = 'asset';
    for (const ak of assetKeys) {
      if (norm.includes(normalizeToken(ak))) {
        asset = dict.assetTerms[ak] ?? ak;
        break;
      }
    }
    candidates.push({
      topic: { field: 'ownership', subject: asset, phase: topicPhaseOf(clause.phase) },
      kind: 'unclear',
      value: clause.text,
      reason: `Forwarded speaker label "${clause.speakerPrefix}:" detected. Confirm who owns "${asset}" before approving.`,
      reasonCode: 'SPEAKER_AMBIGUITY',
      refs: [{ revision, start: clause.start, end: clause.end }],
      category: 'dependencies',
      questionTemplate: `Who will supply the ${asset} — the client or the agency?`,
      sourceOrder: clause.start,
    });
    return candidates;
  }

  // Acceptance criteria statement (e.g. "I will approve when the SVG matches my artwork")
  if (dict.acceptanceTerms.some((t) => norm.includes(normalizeToken(t)))) {
    candidates.push({
      topic: { field: 'acceptance', subject: 'project', phase: 'launch' },
      kind: 'confirmed',
      scope: 'included',
      value: clause.text,
      reason: 'Explicit acceptance or approval condition stated.',
      reasonCode: 'ACCEPTANCE_CRITERIA',
      explanation: `Defines how the client will approve the final deliverable.`,
      refs: [{ revision, start: clause.start, end: clause.end }],
      category: 'acceptance',
      sourceOrder: clause.start,
    });
  }

  // Direct responsibility or existing-asset statement: actor + action + coordinated assets
  for (const span of findAssetObjectSpans(clause.text, clause.start, dict)) {
    const canonicalAsset = span.asset;
    let value: string;
    let reasonCode: string;
    if (span.actor === 'Existing') {
      value = `Client already has ${canonicalAsset}`;
      reasonCode = 'EXISTING_ASSET';
    } else {
      const verb = span.verb;
      const actionLabel = verb === 'create' ? 'creates' : verb === 'build' ? 'builds' : verb === 'design' ? 'designs' : 'supplies';
      value = `${span.actor} ${actionLabel} ${canonicalAsset}`;
      reasonCode = 'ACTOR_ASSET_OWNERSHIP';
    }

    candidates.push({
      topic: { field: 'ownership', subject: canonicalAsset, phase: topicPhaseOf(clause.phase) },
      kind: 'confirmed',
      scope: 'included',
      value,
      reason:
        span.actor === 'Existing'
          ? `The client already has "${canonicalAsset}"; it is a supplied dependency, not work to create.`
          : `Direct responsibility binding: "${span.actor}" owns "${canonicalAsset}".`,
      reasonCode,
      explanation: `Bound strictly to "${canonicalAsset}" — does not assign ownership of other assets.`,
      refs: [{ revision, start: span.headStart, end: span.end }],
      category: 'dependencies',
      sourceOrder: span.headStart,
    });
  }

  return candidates;
}
