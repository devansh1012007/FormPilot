/**
 * Google Forms platform adapter.
 *
 * Wires the detector, parser, filler, navigator and validator into the
 * FormAdapter contract. The most recent BrowserContext is remembered in a
 * module-level store (see context-store.ts) that detect() and extractForm()
 * update, so fillField / validateField / navigate / getFormState can act on
 * the live DOM without an explicit context parameter.
 */
import type { AdapterCapabilities } from '../../shared';
import type { FormAdapter } from '../adapter-interface';
import { detectGoogleForms } from './detector';
import { fillGoogleField } from './filler';
import { getGoogleFormState, navigateGoogleForms } from './navigator';
import { extractGoogleForm, GOOGLE_FORMS_CAPABILITIES } from './parser';
import { validateGoogleField } from './validator';

export { detectGoogleForms } from './detector';
export { extractGoogleForm, GOOGLE_FORMS_CAPABILITIES } from './parser';
export { fillGoogleField } from './filler';
export { getGoogleFormState, navigateGoogleForms } from './navigator';
export { validateGoogleField } from './validator';

/**
 * The Google Forms adapter. Detection reaches 0.9+ on real Google Forms
 * pages; a bare Google URL without a form stays at 0.5, below the registry
 * platform threshold, so the generic engine keeps control there.
 */
export const googleFormsAdapter: FormAdapter = {
  id: 'google-forms',
  name: 'Google Forms',
  version: '1.0.0',

  detect: detectGoogleForms,

  extractForm: extractGoogleForm,

  fillField: fillGoogleField,

  validateField: validateGoogleField,

  navigate: navigateGoogleForms,

  getFormState: getGoogleFormState,

  getCapabilities(): AdapterCapabilities {
    return { ...GOOGLE_FORMS_CAPABILITIES };
  },
};
