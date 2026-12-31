/**
 * One phase resolver for engine rules, the manual-tag path, and display. Wording that places an item in phase two
 * ("in phase 2", "after launch") or at launch ("at launch", "phase one") is read here and nowhere else.
 */
export const PHASE_TWO_CUE_RE = /\b(?:phase\s*(?:two|2|ii)|second\s+phase|future\s+phase|next\s+phase|v2|version\s*2|after\s+launch|post[- ]launch)\b/i;
export const LAUNCH_CUE_RE = /\b(?:(?:at|for|before|on)\s+launch|phase\s*(?:one|1|i)|first\s+phase|launch\s+phase)\b/i;

export type PhaseCue = 'phase_two' | 'launch';

/** Phase named by the wording itself, or null when it names none. Profile phase-two terms extend the built-in cues. */
export function detectPhaseCue(text: string, extraPhaseTwoTerms: readonly string[] = []): PhaseCue | null {
  const lower = text.toLowerCase();
  if (PHASE_TWO_CUE_RE.test(text) || extraPhaseTwoTerms.some((t) => t !== '' && lower.includes(t))) return 'phase_two';
  if (LAUNCH_CUE_RE.test(text)) return 'launch';
  return null;
}

/** Phase stored on candidate topics: only launch and phase two are tracked; "later" items stay in launch scope. */
export function topicPhaseOf(phase: 'launch' | 'phase_two' | 'later'): 'launch' | 'phase_two' {
  return phase === 'phase_two' ? 'phase_two' : 'launch';
}
