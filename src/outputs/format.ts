import type { OutputMode } from '../domain/types';
import type { ReviewState } from '../review/actions';
import { deriveBrief } from './brief';
import { deriveQuestions } from './questions';

export interface FormattedOutput {
  mode: OutputMode;
  text: string;
  canCopy: boolean;
  blockReason: string | null;
}

/**
 * Single plain-text formatter shared by BOTH the live preview and the clipboard adapter.
 * What the user sees in preview is byte-for-byte identical to what is copied.
 */
export function formatOutput(state: ReviewState, mode: OutputMode = state.outputMode): FormattedOutput {
  if (state.analyzedSource === null) {
    return {
      mode,
      text: '',
      canCopy: false,
      blockReason: 'Analyse a client request first.',
    };
  }

  if (state.isStale) {
    return {
      mode,
      text: '',
      canCopy: false,
      blockReason: 'Source text or project type changed since last review. Re-run review or cancel changes before copying.',
    };
  }

  const brief = deriveBrief(state);
  const seenQ = new Set<string>();
  const questions = [
    ...deriveQuestions(state),
    ...brief.conflictQuestions.map((text) => ({ decisionId: '', category: 'scope' as const, text, hidden: false })),
  ]
    .map((q) => ({ ...q, text: q.text.trim() }))
    .filter((q) => {
      if (q.text.length === 0) return false;
      const key = q.text.toLowerCase();
      if (seenQ.has(key)) return false;
      seenQ.add(key);
      return true;
    });

  if (mode === 'checklist') {
    if (brief.scopeItems.length === 0) {
      return {
        mode,
        text: '',
        canCopy: false,
        blockReason: 'No verified tasks are approved yet. Accept supported deliverable/feature items before copying the checklist.',
      };
    }
    const lines: string[] = ['Deliverables checklist'];
    for (const item of brief.scopeItems) {
      lines.push(`- [ ] ${item}`);
    }
    if (brief.exclusions.length > 0) {
      lines.push('', 'Out of scope (do not build)');
      for (const ex of brief.exclusions) {
        lines.push(`- ${ex}`);
      }
    }
    return {
      mode,
      text: lines.join('\n'),
      canCopy: true,
      blockReason: null,
    };
  }

  if (mode === 'questions') {
    if (questions.length === 0) {
      return {
        mode,
        text: '',
        canCopy: false,
        blockReason: 'No open questions remain.',
      };
    }
    const lines: string[] = ['Questions for the client'];
    questions.forEach((q, idx) => {
      lines.push(`${idx + 1}. ${q.text}`);
    });
    return {
      mode,
      text: lines.join('\n'),
      canCopy: true,
      blockReason: null,
    };
  }

  const briefLines: string[] = [];
  if (brief.scopeItems.length > 0) {
    briefLines.push('Confirmed scope');
    for (const item of brief.scopeItems) {
      briefLines.push(`- ${item}`);
    }
  }
  if (brief.facts.length > 0) {
    if (briefLines.length > 0) briefLines.push('');
    briefLines.push('Confirmed details');
    for (const f of brief.facts) {
      briefLines.push(`- ${f}`);
    }
  }
  if (brief.exclusions.length > 0) {
    if (briefLines.length > 0) briefLines.push('');
    briefLines.push('Out of scope');
    for (const ex of brief.exclusions) {
      briefLines.push(`- ${ex}`);
    }
  }
  if (brief.openLabels.length > 0) {
    if (briefLines.length > 0) briefLines.push('');
    briefLines.push('To be confirmed');
    for (const label of brief.openLabels) {
      briefLines.push(`- ${label}: To be confirmed`);
    }
  }

  if (mode === 'brief') {
    if (briefLines.length === 0) {
      return {
        mode,
        text: '',
        canCopy: false,
        blockReason: 'No confirmed items or open fields to include in the brief yet.',
      };
    }
    return {
      mode,
      text: briefLines.join('\n'),
      canCopy: true,
      blockReason: null,
    };
  }

  // Combined mode (default): Brief + Client Questions
  const parts: string[] = [];
  if (briefLines.length > 0) {
    parts.push(briefLines.join('\n'));
  }
  if (questions.length > 0) {
    const qLines = ['Open questions', ...questions.map((q, idx) => `${idx + 1}. ${q.text}`)];
    parts.push(qLines.join('\n'));
  }

  if (parts.length === 0) {
    return {
      mode,
      text: '',
      canCopy: false,
      blockReason: 'No approved facts or open questions to copy yet.',
    };
  }

  return {
    mode,
    text: parts.join('\n\n'),
    canCopy: true,
    blockReason: null,
  };
}
