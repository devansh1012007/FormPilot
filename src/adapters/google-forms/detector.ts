/**
 * Google Forms page detection.
 *
 * Confidence model (spec section: adapter selection):
 *  - a Google Forms URL (forms.google.com, or docs.google.com with a /forms/
 *    path) contributes 0.5 on its own;
 *  - DOM cues (form action pointing at docs.google.com/forms, listitems with
 *    data-item-id, radio/checkbox controls) contribute up to 0.4 combined;
 *  - a full Google Forms page therefore reaches 0.9+ while a bare Google URL
 *    with no form stays at 0.5, deliberately below the registry platform
 *    threshold of 0.7 so it cannot take over a non-form page.
 */
import type { BrowserContext, DetectionResult } from '../../shared';
import { setBrowserContext } from './context-store';
import { getFormTitle, safeQuerySelector } from './dom-helpers';

/** Confidence contributed by a matching Google Forms URL alone. */
const URL_CONFIDENCE = 0.5;
/** Confidence contributed by the form action pointing at docs.google.com/forms. */
const FORM_ACTION_CONFIDENCE = 0.2;
/** Confidence contributed by question listitems carrying data-item-id. */
const LISTITEM_CONFIDENCE = 0.15;
/** Confidence contributed by each kind of choice control. */
const CHOICE_CONTROL_CONFIDENCE = 0.05;
/** Upper bound for the combined DOM cue contribution. */
const MAX_DOM_CONFIDENCE = 0.4;

/** Detect whether the active page is a Google Forms document. */
export async function detectGoogleForms(context: BrowserContext): Promise<DetectionResult> {
  setBrowserContext(context);

  const urlMatch = isGoogleFormsUrl(context.url);
  const doc = context.getDocument();
  const cues: string[] = [];
  let domConfidence = 0;

  if (doc) {
    if (safeQuerySelector(doc, 'form[action*="docs.google.com/forms"]')) {
      cues.push('form-action');
      domConfidence += FORM_ACTION_CONFIDENCE;
    }
    if (safeQuerySelector(doc, 'div[role="listitem"][data-item-id]')) {
      cues.push('listitem-data-item-id');
      domConfidence += LISTITEM_CONFIDENCE;
    }
    if (safeQuerySelector(doc, 'div[role="radio"]')) {
      cues.push('radio-controls');
      domConfidence += CHOICE_CONTROL_CONFIDENCE;
    }
    if (safeQuerySelector(doc, 'div[role="checkbox"]')) {
      cues.push('checkbox-controls');
      domConfidence += CHOICE_CONTROL_CONFIDENCE;
    }
  }
  domConfidence = Math.min(domConfidence, MAX_DOM_CONFIDENCE);
  const confidence = round3(urlMatch ? URL_CONFIDENCE + domConfidence : domConfidence);
  const signals = [...(urlMatch ? ['google-forms-url'] : []), ...cues];

  return {
    detected: urlMatch || cues.length > 0,
    confidence,
    platform: 'google-forms',
    adapterId: 'google-forms',
    formTitle: doc ? getFormTitle(doc) : undefined,
    details: `signals: ${signals.length > 0 ? signals.join(', ') : 'none'}`,
  };
}

/** Whether the URL points at a Google Forms host (forms.google.com or docs.google.com/forms/...). */
function isGoogleFormsUrl(url: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (host === 'forms.google.com') return true;
    if (host === 'docs.google.com' && parsed.pathname.includes('/forms/')) return true;
    return false;
  } catch {
    return false;
  }
}

/** Round a confidence value to three decimals to avoid floating point dust. */
function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}
