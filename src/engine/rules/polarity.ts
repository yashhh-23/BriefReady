import { normalizeToken } from '../../domain/evidence';
import type { CandidateFinding, ReviewProfile, SentenceSegment, Token } from '../../domain/types';
import { getCompiledProfileSets } from './profileCache';

export interface Clause {
  text: string;
  start: number;
  end: number;
  tokens: Token[];
  sentenceIndex: number;
  polarity: 'included' | 'excluded';
  conditional: boolean;
  uncertain: boolean;
  idiomNotOnly: boolean;
  phase: 'launch' | 'phase_two' | 'later';
  speakerPrefix?: string;
}

const CONTRACTION_NEGATIONS = new Set([
  "don't", "doesn't", "didn't", "won't", "wouldn't",
  "can't", "cannot", "shouldn't", "couldn't", "isn't", "aren't", "never",
]);

const AUX_NEGATION_PREV = new Set([
  'do', 'does', 'did', 'will', 'would', 'can', 'should', 'could', 'is', 'are', 'must', 'have',
]);

const EMBEDDED_EXCLUSION_PREPOSITIONS = new Set(['without', 'except', 'excluding']);

export function findNegationTokenIndex(
  group: Token[],
  exclusionSet: Set<string>,
  idiomNotOnly: boolean,
  hasFlexible: boolean,
): number {
  if (idiomNotOnly || hasFlexible) return -1;

  for (let i = 0; i < group.length; i++) {
    const t = group[i]!;
    if (CONTRACTION_NEGATIONS.has(t.norm)) return i;
    if (t.norm === 'not') {
      const prev = group[i - 1]?.norm;
      if (prev && AUX_NEGATION_PREV.has(prev)) return i - 1;
      return i;
    }
    if (t.norm === 'do' && group[i + 1]?.norm === 'not') return i;
    if (t.norm === 'will' && group[i + 1]?.norm === 'not') return i;
    if (
      t.norm === 'no' || t.norm === 'without' || t.norm === 'exclude' ||
      t.norm === 'excluding' || t.norm === 'skip' || t.norm === 'omit' || t.norm === 'avoid'
    ) {
      return i;
    }
    if (i <= 2 && exclusionSet.has(t.norm)) {
      return i;
    }
  }
  return -1;
}

/**
 * Split a token group when an embedded negative scopes only a trailing phrase
 * (e.g. "Build a website with no map or login." -> ["Build a website"] + ["no map or login"],
 *  "Make a site without login." -> ["Make a site"] + ["without login"]). (B06 fix)
 */
function splitEmbeddedNegations(group: Token[]): Token[][] {
  for (let i = 2; i < group.length; i++) {
    const tok = group[i]!;
    const prev = group[i - 1];
    // "with no map or login"
    if (tok.norm === 'no' && prev?.norm === 'with' && i >= 2) {
      const head = group.slice(0, i - 1);
      const tail = group.slice(i);
      if (head.length > 0 && tail.length > 0) return [head, tail];
    }
    // "without login" / "excluding payments" / "except chat"
    if (EMBEDDED_EXCLUSION_PREPOSITIONS.has(tok.norm)) {
      const head = group.slice(0, i);
      const tail = group.slice(i);
      if (head.length > 0 && tail.length > 0) return [head, tail];
    }
  }
  return [group];
}

/**
 * Evaluate clause-level polarity, embedded exclusion splits (B06), contrast splits,
 * conditional/uncertain qualifiers, "not only ... but also" idiom, phase boundaries,
 * and forwarded speaker labels.
 */
export function splitIntoClauses(
  segment: SentenceSegment,
  tokens: Token[],
  sentenceIndex: number,
  profile: ReviewProfile,
  revision: number,
): {
  clauses: Clause[];
  candidates: CandidateFinding[];
  hasPromptInjection: boolean;
  nonEnglishHits: number;
  hasSpeakerLabel: boolean;
} {
  const dict = profile.dictionaries;
  const sets = getCompiledProfileSets(profile);
  const normText = normalizeToken(segment.text);

  const hasPromptInjection = sets.promptInjectionNorms.some((h) => normText.includes(h));

  let nonEnglishHits = 0;
  for (const tok of tokens) {
    if (sets.nonEnglishSet.has(tok.norm)) nonEnglishHits++;
  }

  const speakerMatch = /^\s*([A-Za-z][A-Za-z ]{1,18}):\s+/.exec(segment.text);
  let speakerPrefix: string | undefined;
  if (speakerMatch && speakerMatch[1]) {
    const labelNorm = normalizeToken(speakerMatch[1].trim());
    if (sets.speakerLabelSet.has(labelNorm)) {
      speakerPrefix = speakerMatch[1].trim();
    }
  }

  const idiomNotOnly = /\bnot\s+only\b/.test(normText) && /\bbut\s+also\b/.test(normText);

  // Split tokens on contrast words (unless inside "not only ... but also") and semicolons.
  const contrastGroups: Token[][] = [];
  let current: Token[] = [];

  for (let i = 0; i < tokens.length; i++) {
    const tok = tokens[i];
    if (!tok) continue;
    const isContrast = sets.contrastSet.has(tok.norm);
    const isButAlso = tok.norm === 'but' && tokens[i + 1]?.norm === 'also';

    if (isContrast && !isButAlso && !idiomNotOnly && current.length > 0) {
      contrastGroups.push(current);
      current = [];
      continue;
    }
    if (tok.norm === ';' && current.length > 0) {
      contrastGroups.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) contrastGroups.push(current);

  // Split embedded exclusions ("with no X", "without X") so the main deliverable stays included! (B06)
  const rawClauseGroups: Token[][] = [];
  for (const g of contrastGroups) {
    if (idiomNotOnly) {
      rawClauseGroups.push(g);
    } else {
      rawClauseGroups.push(...splitEmbeddedNegations(g));
    }
  }

  const clauses: Clause[] = [];
  const candidates: CandidateFinding[] = [];

  for (const group of rawClauseGroups) {
    const first = group[0];
    const last = group[group.length - 1];
    if (!first || !last) continue;

    const cStart = first.start;
    let cEnd = last.end;
    if (/^[.,;!?]$/.test(last.raw) && group.length > 1) {
      const prev = group[group.length - 2];
      if (prev) cEnd = prev.end;
    }

    const offsetBase = segment.start;
    const clauseText = segment.text.slice(cStart - offsetBase, cEnd - offsetBase);
    const clauseNorm = normalizeToken(clauseText);

    const hasFlexible = sets.flexibleTimeNorms.some((t) => clauseNorm.includes(t));
    const negIndex = findNegationTokenIndex(group, sets.exclusionSet, idiomNotOnly, hasFlexible);
    const hasExclusion = negIndex >= 0;

    const conditional = group.some((t) => sets.conditionalSet.has(t.norm));
    const uncertain = group.some((t) => sets.uncertainSet.has(t.norm));

    let phase: 'launch' | 'phase_two' | 'later' = 'launch';
    if (sets.phaseTwoNorms.some((t) => clauseNorm.includes(t))) phase = 'phase_two';
    else if (group.some((t) => t.norm === 'later')) phase = 'later';

    const clauseObj: Clause = {
      text: clauseText,
      start: cStart,
      end: cEnd,
      tokens: group,
      sentenceIndex,
      polarity: hasExclusion ? 'excluded' : 'included',
      conditional,
      uncertain,
      idiomNotOnly,
      phase,
      ...(speakerPrefix ? { speakerPrefix } : {}),
    };
    clauses.push(clauseObj);

    // Emit explicit exclusions per matched feature (e.g. "no map or login" -> map excluded, login excluded)
    if (hasExclusion && !uncertain && !conditional && !speakerPrefix && !hasPromptInjection) {
      const afterNegNorm = normalizeToken(group.slice(negIndex).map((t) => t.raw).join(' '));
      const matchedSubjects: string[] = [];

      for (const fk of sets.knownFeatureKeysSorted) {
        const re = new RegExp(`\\b${fk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(afterNegNorm)) {
          const canonical = dict.knownFeatures[fk] ?? fk;
          if (!matchedSubjects.includes(canonical)) matchedSubjects.push(canonical);
        }
      }
      if (matchedSubjects.length === 0) {
        for (const fk of sets.knownFeatureKeysSorted) {
          const re = new RegExp(`\\b${fk.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
          if (re.test(clauseNorm)) {
            const canonical = dict.knownFeatures[fk] ?? fk;
            if (!matchedSubjects.includes(canonical)) matchedSubjects.push(canonical);
          }
        }
      }
      if (matchedSubjects.length === 0) {
        const stopWords = new Set(['at', 'launch', 'in', 'a', 'an', 'the', 'any', 'do', 'not', 'want', 'need', 'include', 'have']);
        const rest = group
          .slice(negIndex + 1)
          .filter((t) => !/^[.,;!?]$/.test(t.raw) && !stopWords.has(t.norm))
          .map((t) => t.raw)
          .join(' ')
          .trim();
        matchedSubjects.push(rest ? normalizeToken(rest) : 'scope_item');
      }

      for (const subject of matchedSubjects) {
        candidates.push({
          topic: {
            field: 'exclusion',
            subject,
            phase: phase === 'phase_two' ? 'phase_two' : 'launch',
          },
          kind: 'confirmed',
          scope: 'excluded',
          value: matchedSubjects.length > 1 ? `Excluded: ${subject}` : `Excluded: ${clauseText}`,
          reason: 'Explicit exclusion detected locally in this clause.',
          reasonCode: 'EXPLICIT_EXCLUSION',
          explanation: `Explicit negation keeps "${subject}" out of confirmed scope.`,
          refs: [{ revision, start: cStart, end: cEnd }],
          clauseSpan: { revision, start: cStart, end: cEnd },
          category: 'scope',
          sourceOrder: cStart,
        });
      }
    }

    if (!hasExclusion && (conditional || uncertain) && !speakerPrefix && !hasPromptInjection) {
      let subject = 'optional_item';
      for (const fk of sets.knownFeatureKeysSorted) {
        if (clauseNorm.includes(normalizeToken(fk))) {
          subject = dict.knownFeatures[fk] ?? fk;
          break;
        }
      }
      let displaySubject = subject.replace(/_/g, ' ');
      if (subject === 'optional_item') {
        const serviceMatch = /\b(razorpay|stripe|paypal|shopify|wordpress|slack|whatsapp|crm)\b/i.exec(clauseText);
        if (serviceMatch && serviceMatch[1]) {
          subject = serviceMatch[1].toLowerCase();
          displaySubject = serviceMatch[1];
        }
      }
      if (subject === 'optional_item' && clauseNorm.includes('later')) {
        subject = 'future_phase_item';
        displaySubject = 'future phase item';
      }

      const reasonCode = conditional ? 'CONDITIONAL_SCOPE' : 'UNCERTAIN_PHASE';
      const reason = conditional
        ? 'Conditional wording (e.g. "if", "unless") means this is not a confirmed launch task.'
        : 'Uncertain or deferred wording (e.g. "maybe", "later") requires confirmation before committing.';

      candidates.push({
        topic: {
          field: 'optional_scope',
          subject,
          phase: phase === 'later' ? 'later' : phase,
        },
        kind: 'unclear',
        value: clauseText,
        reason,
        reasonCode,
        refs: [{ revision, start: cStart, end: cEnd }],
        clauseSpan: { revision, start: cStart, end: cEnd },
        category: 'scope',
        questionTemplate: conditional
          ? `Should "${clauseText}" be included in this release or kept optional?`
          : `Should "${displaySubject}" be planned for phase two or left out of scope?`,
        sourceOrder: cStart,
      });
    }
  }

  return {
    clauses,
    candidates,
    hasPromptInjection,
    nonEnglishHits,
    hasSpeakerLabel: Boolean(speakerPrefix),
  };
}
