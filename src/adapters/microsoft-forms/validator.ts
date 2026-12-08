/**
 * Field validation for the Microsoft Forms adapter.
 *
 * Validation re-reads the live DOM (MS Forms re-renders constantly): a
 * required question is invalid while its control is still empty or unchecked.
 */
import type { NormalizedQuestion, ValidationResult } from '../../shared';
import { getActiveDocument } from './context';
import { isQuestionItemAnswered, resolveQuestionItem } from './dom-helpers';

/**
 * Validate the current state of a single question.
 *
 * @returns invalid when the question is required but its control is
 * currently empty/unchecked, or when it disappeared from the page.
 */
export async function validateMicrosoftField(question: NormalizedQuestion): Promise<ValidationResult> {
  const doc = getActiveDocument();
  if (!doc) return { questionId: question.id, valid: false, message: 'no active document context' };

  const item = resolveQuestionItem(doc, question);
  if (!item) {
    return { questionId: question.id, valid: false, message: 'question is not present in the current DOM' };
  }
  if (!question.required) return { questionId: question.id, valid: true };
  if (isQuestionItemAnswered(item)) return { questionId: question.id, valid: true };
  return {
    questionId: question.id,
    valid: false,
    message: `required question "${question.title}" is currently unanswered`,
  };
}
