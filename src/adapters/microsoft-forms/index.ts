/**
 * Microsoft Forms platform adapter.
 *
 * Implements the FormAdapter contract on top of the detector, parser, filler,
 * validator and navigator modules. A module-level BrowserContext is set by
 * detect()/extractForm() and re-read by every stateful operation, because the
 * MS Forms React frontend re-renders the DOM on each interaction.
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
} from '../../shared';
import type { FormAdapter } from '../adapter-interface';
import { detectMicrosoftForms } from './detector';
import { extractMicrosoftForm, MS_FORMS_CAPABILITIES } from './parser';
import { fillMicrosoftField } from './filler';
import { getMicrosoftFormState, navigateMicrosoftForms } from './navigator';
import { validateMicrosoftField } from './validator';

/** The Microsoft Forms adapter instance registered in the adapter registry. */
export const microsoftFormsAdapter: FormAdapter = {
  id: 'microsoft-forms',
  name: 'Microsoft Forms',
  version: '1.0.0',

  detect(context: BrowserContext): Promise<DetectionResult> {
    return detectMicrosoftForms(context);
  },

  extractForm(context: BrowserContext): Promise<NormalizedForm> {
    return extractMicrosoftForm(context);
  },

  fillField(question: NormalizedQuestion, answer: NormalizedAnswer): Promise<FillResult> {
    return fillMicrosoftField(question, answer);
  },

  validateField(question: NormalizedQuestion): Promise<ValidationResult> {
    return validateMicrosoftField(question);
  },

  navigate(direction: 'next' | 'previous'): Promise<NavigationResult> {
    return navigateMicrosoftForms(direction);
  },

  getFormState(): Promise<FormState> {
    return getMicrosoftFormState();
  },

  getCapabilities(): AdapterCapabilities {
    return { ...MS_FORMS_CAPABILITIES };
  },
};

export { detectMicrosoftForms } from './detector';
export { extractMicrosoftForm, MS_FORMS_CAPABILITIES } from './parser';
export { fillMicrosoftField } from './filler';
export { getMicrosoftFormState, navigateMicrosoftForms } from './navigator';
export { validateMicrosoftField } from './validator';
