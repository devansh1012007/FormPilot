/**
 * Answer validation shared by the background session orchestrator and the
 * submission preflight. Validation is platform-independent: it only inspects
 * the normalized question/answer pair, never the live DOM (DOM-level
 * verification is the content script's job via VALIDATE_FIELD).
 */
import type { NormalizedAnswer, NormalizedForm, NormalizedQuestion, QuestionType } from '../shared/types';

/** A single validation problem found for one question. */
export interface ValidationIssue {
  questionId: string;
  message: string;
}

/** Question types whose answers are expressed through `optionIds`. */
const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>([
  'single_choice',
  'multiple_choice',
  'dropdown',
  'ranking',
  'likert',
  'single_choice_grid',
  'multiple_choice_grid',
]);

/** Pragmatic email shape check (local@domain.tld, no whitespace). */
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** ISO 8601 date or datetime string (YYYY-MM-DD optionally followed by a time). */
const ISO_DATE_PATTERN = /^\d{4}-\d{2}-\d{2}(?:[T ][0-9:.]*(?:Z|[+-]\d{2}:?\d{2})?)?$/;

/**
 * Returns true when the answer value carries no usable content:
 * null/undefined, an empty/whitespace-only string or an empty array.
 * The number 0 is a legitimate value (e.g. a scale answer) and is not empty.
 */
function isEmptyValue(value: NormalizedAnswer['value']): boolean {
  if (value === null || value === undefined) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  return false;
}

/** ISO date check: shape plus calendar validity (rejects 2024-13-45). */
function isIsoDate(value: string): boolean {
  if (!ISO_DATE_PATTERN.test(value)) return false;
  return !Number.isNaN(Date.parse(value));
}

/**
 * Validate one normalized answer against its question.
 *
 * Checks, in order:
 * 1. Required questions must have a non-empty value.
 * 2. Choice questions: every `optionIds` entry must map to an existing option
 *    (only checked when both the answer and the question provide the data).
 * 3. Constraints: minLength / maxLength / pattern for string values,
 *    minimum / maximum for numeric values. Invalid `pattern` regexes are
 *    ignored rather than thrown.
 * 4. Type-specific formats: email (regex), url (URL constructor),
 *    date (ISO 8601), number (must be numeric).
 *
 * Returns the first issue found, or null when the answer is acceptable.
 */
export function validateAnswer(
  question: NormalizedQuestion,
  answer: NormalizedAnswer | undefined,
): ValidationIssue | null {
  const empty = !answer || isEmptyValue(answer.value);

  if (question.required && empty) {
    return {
      questionId: question.id,
      message: `Required question "${question.title}" is unanswered`,
    };
  }
  if (empty) {
    // Optional and empty: nothing further to check.
    return null;
  }

  // Choice options must reference real options of the question.
  if (
    CHOICE_TYPES.has(question.type) &&
    answer.optionIds !== undefined &&
    answer.optionIds.length > 0 &&
    question.options !== undefined &&
    question.options.length > 0
  ) {
    const known = new Set(question.options.map((option) => option.id));
    const unknown = answer.optionIds.filter((id) => !known.has(id));
    if (unknown.length > 0) {
      return {
        questionId: question.id,
        message: `Answer references unknown option id(s): ${unknown.join(', ')}`,
      };
    }
  }

  // Constraints.
  const constraints = question.constraints;
  if (constraints) {
    if (typeof answer.value === 'string') {
      if (constraints.minLength !== undefined && answer.value.length < constraints.minLength) {
        return {
          questionId: question.id,
          message: `Answer is shorter than the required minimum of ${constraints.minLength} characters`,
        };
      }
      if (constraints.maxLength !== undefined && answer.value.length > constraints.maxLength) {
        return {
          questionId: question.id,
          message: `Answer exceeds the maximum of ${constraints.maxLength} characters`,
        };
      }
      if (constraints.pattern !== undefined) {
        try {
          const regexp = new RegExp(constraints.pattern);
          if (!regexp.test(answer.value)) {
            return {
              questionId: question.id,
              message: `Answer does not match the required pattern ${constraints.pattern}`,
            };
          }
        } catch {
          // Invalid regex in the form definition: skip the pattern check.
        }
      }
    }
    if (typeof answer.value === 'number') {
      if (constraints.minimum !== undefined && answer.value < constraints.minimum) {
        return {
          questionId: question.id,
          message: `Answer is below the allowed minimum of ${constraints.minimum}`,
        };
      }
      if (constraints.maximum !== undefined && answer.value > constraints.maximum) {
        return {
          questionId: question.id,
          message: `Answer exceeds the allowed maximum of ${constraints.maximum}`,
        };
      }
    }
  }

  // Type-specific format checks.
  switch (question.type) {
    case 'email':
      if (typeof answer.value === 'string' && !EMAIL_PATTERN.test(answer.value)) {
        return {
          questionId: question.id,
          message: `"${answer.value}" is not a valid email address`,
        };
      }
      break;
    case 'url':
      if (typeof answer.value === 'string') {
        try {
          new URL(answer.value);
        } catch {
          return {
            questionId: question.id,
            message: `"${answer.value}" is not a valid URL`,
          };
        }
      }
      break;
    case 'date':
      if (typeof answer.value === 'string' && !isIsoDate(answer.value)) {
        return {
          questionId: question.id,
          message: `"${answer.value}" is not a valid ISO 8601 date`,
        };
      }
      break;
    case 'number':
      if (typeof answer.value === 'string' && Number.isNaN(Number(answer.value))) {
        return {
          questionId: question.id,
          message: `"${answer.value}" is not a number`,
        };
      }
      break;
    default:
      break;
  }

  return null;
}

/**
 * Validate all questions of the form's (current) section(s) against the given
 * answer map. Returns every issue found; an empty array means the form is
 * ready from a data standpoint. Questions that are optional and unanswered
 * produce no issue.
 */
export function validateFormAnswers(
  form: NormalizedForm,
  answers: Record<string, NormalizedAnswer>,
): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  for (const section of form.sections) {
    for (const question of section.questions) {
      const issue = validateAnswer(question, answers[question.id]);
      if (issue) issues.push(issue);
    }
  }
  return issues;
}
