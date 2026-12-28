/**
 * The generic web form adapter: the universal fallback for any page with
 * native form controls or ARIA widgets. Implements detection, extraction,
 * filling, validation, wizard navigation and form state on top of the
 * content-layer scanners and interaction engine.
 */
import type {
  AdapterCapabilities,
  BrowserContext,
  DetectionResult,
  FillResult,
  FormState,
  NavigationResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  ValidationResult,
} from '../../shared/types';
import type { FormAdapter } from '../adapter-interface';
import type { ScannedField } from '../../content/dom-scanner';
import {
  extractFields,
  findFormRoots,
  findNavButton,
  findSubmitButton,
} from '../../content/dom-scanner';
import { waitForChange } from '../../content/mutation-observer';
import { currentValue, isSelected } from '../../content/interaction-engine';
import { detectGenericForm } from './generic-detector';
import { GENERIC_CAPABILITIES, extractGenericForm, findControlsBySelector } from './generic-parser';
import { fillGenericField } from './generic-filler';

/**
 * The generic web form adapter (universal fallback, id "generic-web").
 */
export const genericAdapter: FormAdapter = {
  id: 'generic-web',
  name: 'Generic Web Forms',
  version: '1.0.0',

  /**
   * Detect a generic web form on the page.
   *
   * @param context - Browser context of the active page.
   * @returns The detection result.
   */
  async detect(context: BrowserContext): Promise<DetectionResult> {
    return detectGenericForm(context);
  },

  /**
   * Extract and normalize the form rooted at the best form root.
   *
   * @param context - Browser context of the active page.
   * @returns The normalized form.
   */
  async extractForm(context: BrowserContext): Promise<NormalizedForm> {
    return extractGenericForm(context);
  },

  /**
   * Fill one question of the form.
   *
   * @param question - The question to fill.
   * @param answer - The normalized answer.
   * @returns The fill result.
   */
  async fillField(question: NormalizedQuestion, answer: NormalizedAnswer): Promise<FillResult> {
    try {
      return await fillGenericField(question, answer);
    } catch (error) {
      return {
        questionId: question.id,
        success: false,
        message: error instanceof Error ? error.message : String(error),
      };
    }
  },

  /**
   * Re-read the DOM and confirm the question is in the expected state
   * (required questions must hold a value).
   *
   * @param question - The question to validate.
   * @returns The validation result.
   */
  async validateField(question: NormalizedQuestion): Promise<ValidationResult> {
    const selector = question.locator.strategy === 'css' ? question.locator.selector : undefined;
    const matches = selector ? findControlsBySelector(selector) : [];
    if (matches.length === 0) {
      return { questionId: question.id, valid: false, message: 'element not found' };
    }
    if (!question.required) return { questionId: question.id, valid: true };

    const primary = matches[Math.min(question.locator.index ?? 0, matches.length - 1)];
    if (isQuestionAnswered(question, matches, primary)) {
      return { questionId: question.id, valid: true };
    }
    return { questionId: question.id, valid: false, message: 'required question is unanswered' };
  },

  /**
   * Move between wizard pages by clicking the visible next / back button
   * (label patterns: next / continue and back / previous / prev).
   *
   * @param direction - Navigation direction.
   * @returns The navigation result.
   */
  async navigate(direction: 'next' | 'previous'): Promise<NavigationResult> {
    const doc = document;
    const button = findNavButton(doc, direction);
    if (!button) return { success: false, message: `no ${direction} button found` };

    const watchTarget = doc.body ?? doc.documentElement;
    const change = waitForChange(watchTarget, 1500);
    button.click();
    const formChanged = await change;
    return {
      success: true,
      formChanged,
      message: formChanged ? undefined : `${direction} button clicked`,
    };
  },

  /**
   * Snapshot the interactive state of the form on the page.
   *
   * @returns The form state.
   */
  async getFormState(): Promise<FormState> {
    const doc = document;
    const root = findFormRoots(doc)[0] ?? doc.body;
    const fields = extractFields(root);

    let answeredCount = 0;
    let requiredRemaining = 0;
    for (const field of fields) {
      if (isFieldAnswered(field)) {
        answeredCount += 1;
      } else if (field.required) {
        requiredRemaining += 1;
      }
    }

    return {
      sectionIndex: 0,
      totalSections: 1,
      currentSectionTitle: undefined,
      answeredCount,
      requiredRemaining,
      canGoNext: findNavButton(doc, 'next') != null,
      canGoPrevious: findNavButton(doc, 'previous') != null,
      canSubmit: findSubmitButton(doc) != null,
    };
  },

  /**
   * Declare the generic engine's capabilities.
   *
   * @returns The adapter capabilities.
   */
  getCapabilities(): AdapterCapabilities {
    return GENERIC_CAPABILITIES;
  },
};

/**
 * Whether a scanned field currently holds an answer.
 *
 * @param field - The scanned field.
 * @returns True when the field is answered.
 */
function isFieldAnswered(field: ScannedField): boolean {
  const el = field.element;
  if (el instanceof HTMLSelectElement) return el.value !== '';
  if (el.getAttribute('role') === 'listbox') {
    return el.querySelector('[aria-selected="true"], [aria-checked="true"]') != null;
  }
  if (field.type === 'single_choice' || field.type === 'multiple_choice') {
    return (field.controls ?? [el]).some((control) => isSelected(control));
  }
  const value = currentValue(el);
  return value != null && value !== '';
}

/**
 * Whether a normalized question currently holds an answer.
 *
 * @param question - The normalized question.
 * @param matches - Controls matched by the question's locator.
 * @param primary - Primary control of the question.
 * @returns True when the question is answered.
 */
function isQuestionAnswered(
  question: NormalizedQuestion,
  matches: HTMLElement[],
  primary: HTMLElement,
): boolean {
  if (question.type === 'file_upload' && primary instanceof HTMLInputElement) {
    return primary.files !== null && primary.files.length > 0;
  }
  if (primary instanceof HTMLSelectElement) return primary.value !== '';
  if (question.type === 'single_choice' || question.type === 'multiple_choice' || question.type === 'dropdown') {
    return matches.some((control) => isSelected(control));
  }
  const value = currentValue(primary);
  return value != null && value !== '';
}
