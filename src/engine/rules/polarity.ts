import { getEnclosingClause, normalizeToken } from '../../domain/evidence';
import { detectPhaseCue } from '../../domain/phase';
import type { CandidateFinding, ReviewProfile, SentenceSegment, Span, Token } from '../../domain/types';
import { isNegatedRemovalClause, isWithdrawalClause } from '../reconcile';
import { tokenizeSentence } from '../tokenize';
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
  /** True when the clause is phrased as a question, so it is not a commitment. */
  inquiry?: boolean;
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

const NEGATORS = new Set(['not', 'never', 'no', ...CONTRACTION_NEGATIONS]);
// Cues that open a negative phrase before the thing being excluded ("no map", "exclude the map", "except login").
const PREFIX_CUES = new Set([
  'no', 'without', 'exclude', 'excluding', 'except', 'skip', 'omit', 'avoid',
]);
// Cues that follow the thing being excluded ("login is excluded", "map is out of scope").
const POSTFIX_CUE_WORDS = new Set(['excluded', 'omitted']);
const POSITIVE_TAIL_STARTERS = new Set([
  'just', 'only', 'instead', 'plus', 'also', 'include', 'including', 'add', 'need', 'want',
  'build', 'make', 'create', 'use', 'with', 'then',
]);
const UNCERTAIN_LEADS = new Set(['maybe', 'perhaps', 'possibly']);
const CONTRAST_WORDS = new Set(['but', 'however', 'yet', 'although', 'though', 'instead', ';']);
const INTERROGATIVE_STARTERS = new Set(['is', 'are', 'do', 'does', 'should', 'can', 'could', 'would', 'will']);

/** "optional", "nice to have": the client has not committed to the item (P1-1). */
const OPTIONAL_RE = /\b(?:optional|nice[- ]to[- ]have|not\s+(?:a\s+)?(?:must|mandatory|essential|necessary))\b/i;
/** "not optional" / "isn't optional" makes the item a firm requirement, so it is never read as optional or excluded. */
const NOT_OPTIONAL_RE = /\b(?:not|isn['\u2019]t|aren['\u2019]t)\s+optional\b/i;
/** Cost or price questions and estimate requests are inquiries for the agency, not scope (P1-1). */
const COST_INQUIRY_RE = /\b(?:how\s+much|what(?:['\u2019]s|\s+is|\s+would|\s+will)?\s+(?:it|that|this|a\s+\w+)?\s*(?:cost|price)|(?:price|cost|quote|estimate)\s+(?:for|of)|ballpark|rough\s+(?:cost|estimate))\b/i;

const OPTIONAL_WORDS = new Set(['must', 'mandatory', 'essential', 'necessary']);

function isOptionalWording(text: string): boolean {
  return OPTIONAL_RE.test(text) && !NOT_OPTIONAL_RE.test(text);
}

/**
 * "We don't have a website", "we have no logo": a statement about the current situation, not a request to
 * leave something out. The client's absence of an item usually explains why they want it built (F3).
 */
const NEGATED_POSSESSION_RE = /\b(?:we|i)\s+(?:(?:do|did)\s*n['\u2019]?t|do\s+not|don['\u2019]t|dont|currently\s+(?:do\s*n['\u2019]?t|do\s+not)|never)\s+(?:currently\s+|yet\s+)?(?:have|own|got)\b|\b(?:we|i)\s+(?:have|has|own)\s+no\b|\b(?:we|i)\s+(?:haven['\u2019]t|have\s+not)\s+(?:got|yet)\b/i;

export function isNegatedPossession(text: string): boolean {
  return NEGATED_POSSESSION_RE.test(text);
}

/**
 * "No later than 15 May" is an upper bound on a date, not a negation or a deferral (F7).
 * Removing the phrase before polarity checks keeps the rest of the clause readable.
 */
const BOUND_PHRASE_RE = /^(?:no|not)$/;
function withoutBoundPhrases(group: Token[]): Token[] {
  const out: Token[] = [];
  for (let i = 0; i < group.length; i++) {
    const t = group[i]!;
    if (BOUND_PHRASE_RE.test(t.norm) && ['later', 'earlier'].includes(group[i + 1]?.norm ?? '') && group[i + 2]?.norm === 'than') {
      i += 2;
      continue;
    }
    // "not after 15 May", "not beyond June": same bound without "than".
    if (t.norm === 'not' && ['after', 'beyond'].includes(group[i + 1]?.norm ?? '')) {
      i += 1;
      continue;
    }
    out.push(t);
  }
  return out;
}

/** Index of the "leave ... out" particle for a separated phrasal verb ("leave login out"), or -1. */
function findLeaveOutParticle(group: Token[], i: number): number {
  if (group[i]?.norm !== 'leave') return -1;
  if (group[i + 1]?.norm === 'out') return i + 1;
  for (let j = i + 1; j < group.length && j <= i + 6; j++) {
    const n = group[j]!;
    if (/^[.,;!?]$/.test(n.raw)) return -1;
    if (n.norm === 'out') return j;
  }
  return -1;
}

/** Index of a postfix exclusion predicate ("out of scope", "excluded", "left out"), or -1. */
function findPostfixCueIndex(group: Token[]): number {
  for (let i = 0; i < group.length; i++) {
    const n = group[i]!.norm;
    if (POSTFIX_CUE_WORDS.has(n)) return i;
    if (n === 'out' && group[i + 1]?.norm === 'of' && group[i + 2]?.norm === 'scope') return i;
    if (n === 'left' && group[i + 1]?.norm === 'out') return i;
    // "login not included", "login isn't included"
    if (group[i + 1]?.norm === 'included' && (n === 'not' || CONTRACTION_NEGATIONS.has(n)) && i > 0) return i;
  }
  return -1;
}

/** True when a negative predicate is itself negated ("not out of scope", "isn't excluded"): the item stays included. */
function isDoubleNegated(group: Token[]): boolean {
  const idx = findPostfixCueIndex(group);
  if (idx < 0) return false;
  for (let j = Math.max(0, idx - 3); j < idx; j++) {
    if (NEGATORS.has(group[j]!.norm) && j !== idx) return true;
  }
  return false;
}

function findNegationTokenIndex(
  rawGroup: Token[],
  exclusionSet: Set<string>,
  idiomNotOnly: boolean,
  hasFlexible: boolean,
): number {
  const group = withoutBoundPhrases(rawGroup);
  if (group.length !== rawGroup.length) {
    const idx = findNegationTokenIndex(group, exclusionSet, idiomNotOnly, hasFlexible);
    return idx < 0 ? -1 : rawGroup.indexOf(group[idx]!);
  }
  if (idiomNotOnly || hasFlexible) return -1;
  // "We don't have a website": current state, not an exclusion.
  if (NEGATED_POSSESSION_RE.test(group.map((t) => t.raw).join(' '))) return -1;
  // "Login is not optional": a firm requirement, never an exclusion.
  if (group.some((t, i) => t.norm === 'optional' && NEGATORS.has(group[i - 1]?.norm ?? ''))) return -1;
  // "Login is not mandatory": optional wording, held as an open question rather than an exclusion.
  if (group.some((t, i) => NEGATORS.has(t.norm) && OPTIONAL_WORDS.has(group[i + 1]?.norm ?? '') || (group[i + 1]?.norm === 'a' && OPTIONAL_WORDS.has(group[i + 2]?.norm ?? '')))) return -1;
  // "Login is not out of scope": double negation keeps the item included.
  if (isDoubleNegated(group)) return -1;

  const postfix = findPostfixCueIndex(group);

  for (let i = 0; i < group.length; i++) {
    if (postfix === i) return i;
    const t = group[i]!;
    if (CONTRACTION_NEGATIONS.has(t.norm)) return i;
    if (t.norm === 'not') {
      const prev = group[i - 1]?.norm;
      if (prev && AUX_NEGATION_PREV.has(prev)) return i - 1;
      return i;
    }
    if (t.norm === 'do' && group[i + 1]?.norm === 'not') return i;
    if (t.norm === 'will' && group[i + 1]?.norm === 'not') return i;
    if (PREFIX_CUES.has(t.norm) || (t.norm === 'leave' && findLeaveOutParticle(group, i) >= 0)) {
      return i;
    }
    if (i <= 2 && exclusionSet.has(t.norm)) {
      return i;
    }
  }
  return postfix;
}

const POSTPOSED_TAIL_LEADS = new Set(['with', 'and', 'plus']);
const NEVER = Number.POSITIVE_INFINITY;

/**
 * Per-group lookup tables that make every split decision O(1). All tables are filled in one pass over the tokens
 * (the "leave ... out" particle search looks at most six tokens ahead), so splitting a group is O(T) overall.
 */
interface SplitIndex {
  norms: string[];
  /** First index >= k that opens an embedded exclusion ("with no X", "without X"). */
  nextEmbedded: number[];
  /** First index >= k holding an uncertainty lead ("maybe"). */
  nextUncertain: number[];
  /** Index of the "out" particle for a "leave" cue at k, or NEVER. */
  leaveOut: number[];
  /** Smallest index >= k at which a negative cue (prefix or postfix) is complete. */
  readyFrom: number[];
  /** Smallest completion index >= k of a postfix cue that is not the "not included" form. */
  postfixFrom: number[];
  /** Smallest completion index >= k of a "not included" / "isn't included" cue. */
  notIncludedFrom: number[];
  /** First index >= k holding a launch-phase cue start ("at launch", "phase one"). */
  nextLaunchCue: number[];
  /** First index >= k holding a phase-two cue start ("phase two", "phase 2", "v2", "after launch"). */
  nextPhaseTwoCue: number[];
}

function buildSplitIndex(group: Token[]): SplitIndex {
  const T = group.length;
  const norms = group.map((t) => t.norm);
  const nextEmbedded: number[] = new Array<number>(T + 3).fill(NEVER);
  const nextUncertain: number[] = new Array<number>(T + 3).fill(NEVER);
  const readyFrom: number[] = new Array<number>(T + 3).fill(NEVER);
  const postfixFrom: number[] = new Array<number>(T + 3).fill(NEVER);
  const notIncludedFrom: number[] = new Array<number>(T + 3).fill(NEVER);
  const nextLaunchCue: number[] = new Array<number>(T + 3).fill(NEVER);
  const nextPhaseTwoCue: number[] = new Array<number>(T + 3).fill(NEVER);
  const leaveOut: number[] = new Array<number>(T).fill(NEVER);
  for (let i = T - 1; i >= 0; i--) {
    const n = norms[i]!;
    const next = norms[i + 1];
    nextEmbedded[i] = (n === 'no' && i >= 1 && norms[i - 1] === 'with') || EMBEDDED_EXCLUSION_PREPOSITIONS.has(n) ? i : nextEmbedded[i + 1]!;
    nextUncertain[i] = UNCERTAIN_LEADS.has(n) ? i : nextUncertain[i + 1]!;

    const isLaunchHere =
      (n === 'at' || n === 'for' || n === 'before' || n === 'on') && next === 'launch' ||
      n === 'phase' && (next === 'one' || next === '1' || next === 'i');
    const isPhaseTwoHere =
      n === 'phase' && (next === 'two' || next === '2' || next === 'ii') ||
      (n === 'second' || n === 'future' || n === 'next') && next === 'phase' ||
      n === 'after' && next === 'launch' ||
      n === 'v2' ||
      n === 'post-launch';
    nextLaunchCue[i] = isLaunchHere ? i : nextLaunchCue[i + 1]!;
    nextPhaseTwoCue[i] = isPhaseTwoHere ? i : nextPhaseTwoCue[i + 1]!;

    let ready = NEVER;
    if (PREFIX_CUES.has(n) || CONTRACTION_NEGATIONS.has(n) || n === 'not') ready = i;
    else if (n === 'leave') {
      const p = findLeaveOutParticle(group, i);
      if (p >= 0) {
        leaveOut[i] = p;
        ready = p;
      }
    }
    let postfix = NEVER;
    if (POSTFIX_CUE_WORDS.has(n)) postfix = i;
    else if (n === 'out' && next === 'of' && norms[i + 2] === 'scope') postfix = i + 2;
    else if (n === 'left' && next === 'out') postfix = i + 1;
    const notIncluded = next === 'included' && (n === 'not' || CONTRACTION_NEGATIONS.has(n)) ? i + 1 : NEVER;
    postfixFrom[i] = Math.min(postfix, postfixFrom[i + 1]!);
    notIncludedFrom[i] = Math.min(notIncluded, notIncludedFrom[i + 1]!);
    readyFrom[i] = Math.min(ready, postfix, readyFrom[i + 1]!);
  }
  return { norms, nextEmbedded, nextUncertain, leaveOut, readyFrom, postfixFrom, notIncludedFrom, nextLaunchCue, nextPhaseTwoCue };
}

const UNDECIDED_TAIL_RE = /\b(?:(?:have|has|had|are|is|am)?\s*not\s+(?:yet\s+)?(?:decided|confirmed|fixed|finali[sz]ed|settled|chosen|sure|certain)|undecided)\b/i;

/** First comma / "and" in (lo, hi-1) where the intent or phase changes, or -1. Mirrors the head/tail cue rules on index ranges. */
function findIntentChange(group: Token[], ix: SplitIndex, lo: number, hi: number): number {
  const { norms } = ix;
  const headNegativeAfter = ix.readyFrom[lo]!;
  const headStartsUncertain = UNCERTAIN_LEADS.has(norms[lo]!);
  const firstUncertain = ix.nextUncertain[lo]!;
  const firstLaunch = ix.nextLaunchCue[lo]!;
  const firstPhaseTwo = ix.nextPhaseTwoCue[lo]!;
  for (let j = lo + 1; j < hi - 1; j++) {
    const tok = group[j]!;
    if (tok.raw !== ',' && tok.norm !== 'and') continue;
    const t = j + 1;
    const tailNorm = norms[t]!;
    // Negative cue fully inside head [lo, j).
    const headNegative = headNegativeAfter < j;
    const leave = ix.leaveOut[t]!;
    const tailStartsNegative =
      PREFIX_CUES.has(tailNorm) || CONTRACTION_NEGATIONS.has(tailNorm) || tailNorm === 'not' || (tailNorm === 'leave' && leave < hi);
    const tailStartsPositive = POSITIVE_TAIL_STARTERS.has(tailNorm);
    const tailStartsUncertain = !headStartsUncertain && firstUncertain >= j && UNCERTAIN_LEADS.has(tailNorm);
    const tailHasPostposedNegative =
      !headNegative && POSTPOSED_TAIL_LEADS.has(tailNorm) && (ix.postfixFrom[t]! < hi || ix.notIncludedFrom[t + 1]! < hi);
    // O(1) opposite-phase split ("three pages at launch and five pages in phase two").
    const hLaunch = firstLaunch < j;
    const hP2 = firstPhaseTwo < j;
    const tLaunch = ix.nextLaunchCue[t]! < hi;
    const tP2 = ix.nextPhaseTwoCue[t]! < hi;
    const phaseChange = (hLaunch && !hP2 && tP2 && !tLaunch) || (hP2 && !hLaunch && tLaunch && !tP2);
    if ((!headNegative && tailStartsNegative) || (headNegative && tailStartsPositive) || tailHasPostposedNegative || tailStartsUncertain || phaseChange) {
      return j;
    }
  }
  return -1;
}

/**
 * Split a token group where the intent changes inside one sentence (B06, P0-3):
 *  - "Build a website with no map or login." -> ["Build a website"] + ["no map or login"]
 *  - "Make a site without login."            -> ["Make a site"] + ["without login"]
 *  - "Website with menu and map, no online ordering." -> positive head + negative tail
 *  - "No map, just a menu."                  -> negative head + positive tail
 *  - "Build a site and exclude the map."     -> positive head + negative tail
 * A list that shares one negative ("No login, map or menu") is never split.
 *
 * Works on index ranges of one precomputed table, so a group of T tokens is split in O(T) with each token
 * copied into exactly one output piece. Piece boundaries match the earlier recursive head/tail copying exactly.
 */
function splitEmbeddedNegations(group: Token[]): Token[][] {
  const T = group.length;
  if (T < 3) return [group];
  const ix = buildSplitIndex(group);
  const pieces: Token[][] = [];
  const stack: Array<[number, number]> = [[0, T]];
  while (stack.length > 0) {
    const [lo, hi] = stack.pop()!;
    // "with no map or login" / "without login" / "excluding payments" / "except chat" (needs two tokens before the cue).
    const embedded = lo + 2 < hi ? ix.nextEmbedded[lo + 2]! : NEVER;
    if (embedded < hi) {
      const headEnd = ix.norms[embedded] === 'no' && ix.norms[embedded - 1] === 'with' ? embedded - 1 : embedded;
      stack.push([embedded, hi], [lo, headEnd]);
      continue;
    }
    // Change of intent across a comma or "and".
    const j = findIntentChange(group, ix, lo, hi);
    if (j >= 0) {
      stack.push([j + 1, hi], [lo, j]);
      continue;
    }
    pieces.push(lo === 0 && hi === T ? group : group.slice(lo, hi));
  }
  return pieces;
}

/**
 * Classify the single sub-clause of `source` that contains `span`, using the same cue rules
 * as the local engine, so AI claims are held to the local polarity reading (P0-2, P0-3).
 */
export function classifySpanPolarity(source: string, span: Span): 'included' | 'excluded' | 'inquiry' {
  const enclosing = getEnclosingClause(source, span);
  const tokens = tokenizeSentence(
    { text: enclosing.text, start: enclosing.start, end: enclosing.end, lineIndex: 0 },
    0,
  );
  const normText = normalizeToken(enclosing.text);
  const idiom = /\bnot\s+only\b/.test(normText) && /\bbut\s+also\b/.test(normText);
  const flexible = /\bno\s+rush\b|\bno\s+deadline\b|\bflexible\b/.test(normText);
  if (idiom || flexible) return 'included';

  const groups: Token[][] = [];
  let current: Token[] = [];
  for (const tok of tokens) {
    if (CONTRAST_WORDS.has(tok.norm) && current.length > 0) {
      groups.push(current);
      current = [];
      continue;
    }
    current.push(tok);
  }
  if (current.length > 0) groups.push(current);

  const pieces = groups.flatMap((g) => splitEmbeddedNegations(g));
  let owner: Token[] | undefined;
  for (const piece of pieces) {
    if (piece[0]!.start <= span.start) owner = piece;
  }
  if (!owner) return 'included';
  const first = owner[0]!;
  if (isOptionalWording(owner.map((t) => t.raw).join(' '))) return 'inquiry';
  if (
    owner.some((t) => t.raw === '?') ||
    (INTERROGATIVE_STARTERS.has(first.norm) && enclosing.text.trim().endsWith('?'))
  ) {
    return 'inquiry';
  }
  return findNegationTokenIndex(owner, new Set(), false, false) >= 0 ? 'excluded' : 'included';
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
  /** Most candidates worth emitting; clauses are still returned, but candidate objects stop after this many. */
  maxCandidates = Number.POSITIVE_INFINITY,
): {
  clauses: Clause[];
  candidates: CandidateFinding[];
  hasPromptInjection: boolean;
  nonEnglishHits: number;
  hasSpeakerLabel: boolean;
} {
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
    const inquiry = group.some((t) => t.raw === '?');
    const negIndex = inquiry ? -1 : findNegationTokenIndex(group, sets.exclusionSet, idiomNotOnly, hasFlexible);
    const hasExclusion = negIndex >= 0;
    const isPostfixCue = hasExclusion && findPostfixCueIndex(group) === negIndex;
    const isExceptCue = hasExclusion && group[negIndex]?.norm === 'except';

    const conditional = group.some((t) => sets.conditionalSet.has(t.norm));
    // A question ("Is a map necessary?") is never a commitment, so it is held as unresolved.
    const optional = isOptionalWording(clauseText);
    const costInquiry = COST_INQUIRY_RE.test(clauseText);
    const boundFree = withoutBoundPhrases(group);
    const uncertain = inquiry || optional || costInquiry || boundFree.some((t) => sets.uncertainSet.has(t.norm));

    let phase: 'launch' | 'phase_two' | 'later' = 'launch';
    if (detectPhaseCue(clauseNorm, sets.phaseTwoNorms) === 'phase_two') phase = 'phase_two';
    else if (boundFree.some((t) => t.norm === 'later')) phase = 'later';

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
      ...(inquiry || costInquiry ? { inquiry: true } : {}),
      phase,
      ...(speakerPrefix ? { speakerPrefix } : {}),
    };
    clauses.push(clauseObj);

    // Candidate objects past the caller's budget would be discarded, so they are not built.
    const budgetLeft = candidates.length < maxCandidates;

    // Check negated removal ("Do not remove login", "Do not cancel the launch date") and withdrawal clauses FIRST.
    const isNegatedRemoval = isNegatedRemovalClause(clauseText);
    const isRetractionOrUndecided =
      isNegatedRemoval ||
      isWithdrawalClause(clauseText) ||
      (UNDECIDED_TAIL_RE.test(clauseText) && !sets.knownFeatureTests.some(({ re }) => re.test(clauseNorm)));

    // Emit explicit exclusions per matched feature (e.g. "no map or login" -> map excluded, login excluded)
    if (budgetLeft && hasExclusion && !isRetractionOrUndecided && !uncertain && !conditional && !speakerPrefix && !hasPromptInjection) {
      // Prefix cues ("no map") scope over the words after them; postfix cues ("map is out of scope") over the words before.
      const scopedNorm = normalizeToken(
        (isPostfixCue ? group.slice(0, negIndex) : group.slice(negIndex)).map((t) => t.raw).join(' '),
      );
      const matchedSubjects: string[] = [];

      // Stateless (non-global) compiled tests, so no lastIndex needs resetting.
      for (const { canonical, re } of sets.knownFeatureTests) {
        if (re.test(scopedNorm) && !matchedSubjects.includes(canonical)) matchedSubjects.push(canonical);
      }
      if (matchedSubjects.length === 0) {
        for (const { canonical, re } of sets.knownFeatureTests) {
          if (re.test(clauseNorm) && !matchedSubjects.includes(canonical)) matchedSubjects.push(canonical);
        }
      }
      if (isExceptCue && matchedSubjects.length === 0) {
        // "except Sunday": the excluded item is not a known feature, so show the whole clause for review.
        candidates.push({
          topic: { field: 'optional_scope', subject: 'scope_exception', phase: phase === 'phase_two' ? 'phase_two' : 'launch' },
          kind: 'unclear',
          value: clauseText,
          reason: 'An "except" exception was found but the excepted item is not recognised. Confirm what is left out.',
          reasonCode: 'UNCERTAIN_EXCEPTION',
          refs: [{ revision, start: cStart, end: cEnd }],
          clauseSpan: { revision, start: cStart, end: cEnd },
          category: 'scope',
          questionTemplate: `What exactly is left out in "${clauseText}"?`,
          sourceOrder: cStart,
        });
        continue;
      }
      if (matchedSubjects.length === 0) {
        const stopWords = new Set([
          'at', 'launch', 'in', 'a', 'an', 'the', 'any', 'do', 'not', 'want', 'need', 'include', 'have',
          'is', 'are', 'be', 'should', 'will', 'must', 'we', 'i', 'it', 'this', 'that',
        ]);
        const rest = (isPostfixCue ? group.slice(0, negIndex) : group.slice(negIndex + 1))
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

    if (budgetLeft && !hasExclusion && (conditional || uncertain) && !speakerPrefix && !hasPromptInjection) {
      let subject = 'optional_item';
      let hasKnownFeature = false;
      for (const { canonical, norm } of sets.knownFeatureTests) {
        if (clauseNorm.includes(norm)) {
          subject = canonical;
          hasKnownFeature = true;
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
        // P2-1: never present the placeholder as if the client wrote it. Quote their words; analyze.ts
        // may later resolve "it" when exactly one preceding feature is plausible.
        displaySubject = clauseText;
      }

      const isCostInquiry = costInquiry && !hasKnownFeature;
      if (isCostInquiry) {
        subject = 'cost_estimate';
        displaySubject = 'cost estimate';
      }
      const reasonCode = isCostInquiry
        ? 'COST_INQUIRY_NOT_SCOPE'
        : inquiry
          ? 'INQUIRY_NOT_COMMITMENT'
          : optional
            ? 'OPTIONAL_NOT_COMMITTED'
            : conditional ? 'CONDITIONAL_SCOPE' : 'UNCERTAIN_PHASE';
      const reason = isCostInquiry
        ? 'A price or estimate question is a request for information, not a deliverable or a budget.'
        : inquiry
          ? 'Phrased as a question, so it is not a commitment. Confirm whether it is wanted.'
          : optional
            ? 'Marked optional, so it is not a committed deliverable. Confirm whether it is wanted.'
            : conditional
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
        questionTemplate: isCostInquiry
          ? `You asked: "${clauseText}". What budget range should the estimate work within?`
          : optional
            ? `Is "${displaySubject}" wanted, or should it be left out? It was described as optional.`
            : inquiry
          ? subject === 'optional_item'
            ? `Do you want this included? You asked: "${clauseText}"`
            : `Do you want "${displaySubject}" included in this project?`
          : conditional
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
