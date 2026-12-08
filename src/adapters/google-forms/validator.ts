/**
 * Google Forms field validation: re-read the live DOM and confirm a question
 * is in the state the engine expects. A required question without a checked
 * control or a non-empty text input is invalid; optional questions are valid
 * even when they were skipped.
 */
import type { NormalizedQuestion, ValidationResult } from '../../shared';
import { getActiveDocument } from './context-store';
import { isListitemAnswered, resolveListitem } from './dom-helpers';

/** Re-read the DOM and validate the current state of one question. */
export async function validateGoogleField(question: NormalizedQuestion): Promise<ValidationResult> {
  const doc = getActiveDocument();
  if (!doc) {
    return {
      questionId: question.id,
      valid: false,
      message: 'no active browser context — run detect or extractForm first',
    };
  }
  const listitem = resolveListitem(doc, question);
  if (!listitem) {
    return {
      questionId: question.id,
      valid: false,
      message: `question element for "${question.id}" not found in DOM`,
    };
  }
  if (!question.required) return { questionId: question.id, valid: true };
  if (isListitemAnswered(listitem)) return { questionId: question.id, valid: true };
  return {
    questionId: question.id,
    valid: false,
    message: `required question "${question.title}" is not answered`,
  };
}
