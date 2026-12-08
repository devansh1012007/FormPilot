/**
 * Detection heuristics for Microsoft Forms pages.
 *
 * Signals and weights:
 *  - URL hostname forms.office.com / forms.microsoft.com / forms.live.com: 0.5
 *  - DOM cues (questionItem containers, questionTitle markers, assets
 *    referencing a Microsoft Forms domain): up to 0.45 combined
 *
 * A URL match alone yields 0.5 — deliberately below the 0.7 platform
 * threshold so a generic page on a Forms domain never hijacks control.
 * URL plus DOM cues reaches >= 0.9.
 */
import type { BrowserContext, DetectionResult } from '../../shared';
import { setBrowserContext } from './context';
import { readMicrosoftFormTitle } from './dom-helpers';

/** Hostnames the Microsoft Forms product is served from. */
const MS_FORMS_HOSTNAMES = new Set(['forms.office.com', 'forms.microsoft.com', 'forms.live.com']);

/** Pattern matching asset URLs served from a Microsoft Forms domain. */
const MS_FORMS_ASSET_PATTERN = /forms\.(office|microsoft|live)\.com/i;

/**
 * Confidence an adapter must reach before the registry lets it take over.
 * Mirrors PLATFORM_CONFIDENCE_THRESHOLD from ../adapter-registry (kept local
 * because adapters must not import the registry).
 */
const PLATFORM_CONFIDENCE_THRESHOLD = 0.7;

/**
 * Detect whether the current page is a Microsoft Forms form.
 *
 * @returns a DetectionResult with `platform: 'microsoft-forms'` and the
 * combined confidence; `detected` is true only at or above the platform
 * threshold of 0.7.
 */
export async function detectMicrosoftForms(context: BrowserContext): Promise<DetectionResult> {
  setBrowserContext(context);

  const reasons: string[] = [];
  let confidence = 0;

  const hostname = safeHostname(context.url);
  if (hostname && MS_FORMS_HOSTNAMES.has(hostname)) {
    confidence += 0.5;
    reasons.push(`url hostname "${hostname}" is a Microsoft Forms domain`);
  }

  const doc = context.getDocument();
  if (doc) {
    if (doc.querySelector('[data-automation-id="questionItem"]')) {
      confidence += 0.25;
      reasons.push('found [data-automation-id="questionItem"] containers');
    }
    if (doc.querySelector('[data-automation-id="questionTitle"]')) {
      confidence += 0.05;
    }
    const hasFormsAsset = Array.from(doc.querySelectorAll('script[src], link[href]')).some((el) =>
      MS_FORMS_ASSET_PATTERN.test(el.getAttribute('src') ?? el.getAttribute('href') ?? ''),
    );
    if (hasFormsAsset) {
      confidence += 0.15;
      reasons.push('page assets reference a Microsoft Forms domain');
    }
  }
  confidence = Math.min(1, confidence);

  const formTitle = readMicrosoftFormTitle(doc);
  return {
    detected: confidence >= PLATFORM_CONFIDENCE_THRESHOLD,
    confidence,
    platform: 'microsoft-forms',
    adapterId: 'microsoft-forms',
    ...(formTitle ? { formTitle } : {}),
    ...(reasons.length > 0 ? { details: reasons.join('; ') } : {}),
  };
}

/** Lowercased hostname of a URL, or '' when the URL cannot be parsed. */
function safeHostname(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}
