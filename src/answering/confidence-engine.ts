/**
 * Confidence scoring and triage classification for answers.
 *
 * The confidence engine converts a match result into a 0..1 score and maps
 * that score onto a triage decision (auto-accept / needs review / unresolved).
 * It is completely platform-independent and pure: no DOM, no providers.
 */
import type { QuestionConstraints } from '../shared/types';

/**
 * Marker appended to answer explanations whenever a constraint violation has
 * already been penalized. The orchestrator uses it to avoid applying the
 * constraint penalty twice.
 */
export const CONSTRAINT_VIOLATION_NOTE = 'constraint check failed';

/** Inputs for {@link scoreAnswer}. */
export interface ScoreAnswerParams {
  /** How the answer source was located. */
  matchType: 'exact' | 'normalized' | 'fuzzy' | 'semantic' | 'memory' | 'manual' | 'none';
  /** Raw match score (0..1) from the matching ladder; used for fuzzy matches. */
  matchScore: number;
  /** Whether a concrete option could be resolved for choice questions. */
  optionResolved: boolean;
  /** Whether the question was required (reserved for future weighting). */
  required: boolean;
  /** Whether the produced value satisfies the question constraints. */
  constraintsSatisfied: boolean;
}

/**
 * Compute a 0..1 confidence score for an answer.
 *
 * Base score by match type: exact 1, normalized 0.92, fuzzy clamped to
 * 0.6..0.9 from the raw match score, semantic 0.8, memory 0.75, manual 1,
 * none 0. A choice answer whose option could not be resolved loses 0.2 and a
 * value that violates the question constraints loses 0.25. The result is
 * clamped to 0..1.
 */
export function scoreAnswer(params: ScoreAnswerParams): number {
  let score: number;
  switch (params.matchType) {
    case 'exact':
      score = 1;
      break;
    case 'manual':
      score = 1;
      break;
    case 'normalized':
      score = 0.92;
      break;
    case 'fuzzy':
      score = Math.min(0.9, Math.max(0.6, params.matchScore));
      break;
    case 'semantic':
      score = 0.8;
      break;
    case 'memory':
      score = 0.75;
      break;
    case 'none':
      score = 0;
      break;
  }
  if (!params.optionResolved) score -= 0.2;
  if (!params.constraintsSatisfied) score -= 0.25;
  const clamped = Math.min(1, Math.max(0, score));
  return Math.round(clamped * 1e6) / 1e6;
}

/**
 * Map a confidence score onto a triage decision.
 *
 * Scores of 0.85 and above are auto-accepted, scores at or above the session
 * threshold are marked for review, anything below is unresolved.
 */
export function classify(confidence: number, threshold: number): 'auto' | 'review' | 'unresolved' {
  if (confidence >= 0.85) return 'auto';
  if (confidence >= threshold) return 'review';
  return 'unresolved';
}

/**
 * Validate a candidate value against question constraints
 * (pattern, minLength/maxLength for text, minimum/maximum for numbers).
 *
 * Returns true when no constraint applies or when every value satisfies all
 * applicable constraints. Invalid regex patterns are ignored gracefully.
 */
export function checkConstraints(
  value: string | string[] | number | null,
  constraints?: QuestionConstraints,
): boolean {
  if (!constraints) return true;
  if (value === null) return true;
  const asString = typeof value === 'number' ? String(value) : Array.isArray(value) ? value.join(', ') : value;
  const targets = Array.isArray(value) ? value : [asString];

  const { minLength, maxLength, minimum, maximum, pattern } = constraints;
  if (minLength !== undefined && !targets.every((t) => t.length >= minLength)) return false;
  if (maxLength !== undefined && !targets.every((t) => t.length <= maxLength)) return false;
  if (pattern !== undefined) {
    try {
      const regex = new RegExp(pattern);
      if (!targets.every((t) => regex.test(t))) return false;
    } catch {
      // An invalid constraint pattern must not fail the answer outright.
    }
  }
  if (minimum !== undefined || maximum !== undefined) {
    const numeric = typeof value === 'number' ? [value] : targets.map((t) => Number(t));
    if (numeric.every((n) => Number.isFinite(n))) {
      if (minimum !== undefined && !numeric.every((n) => n >= minimum)) return false;
      if (maximum !== undefined && !numeric.every((n) => n <= maximum)) return false;
    }
  }
  return true;
}
