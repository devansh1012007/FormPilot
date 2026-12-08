/**
 * Generic web form detection: any page exposing at least one form root
 * with at least one scannable field is a candidate for the generic engine.
 */
import type { BrowserContext, DetectionResult } from '../../shared/types';
import { extractFields, findFormRoots } from '../../content/dom-scanner';

/** Highest confidence the generic fallback ever reports. */
const MAX_CONFIDENCE = 0.85;

/**
 * Detect a generic web form on the page: detected when the best form root
 * holds at least one field; confidence grows with the field count
 * (0.3 + 0.1 per field, capped at 0.85).
 *
 * @param context - Browser context of the active page.
 * @returns The detection result for the generic-web platform.
 */
export async function detectGenericForm(context: BrowserContext): Promise<DetectionResult> {
  const notDetected: DetectionResult = { detected: false, confidence: 0, platform: 'generic-web' };
  const doc = context.getDocument();
  if (!doc) return notDetected;

  const roots = findFormRoots(doc);
  const bestRoot = roots[0];
  if (!bestRoot) return notDetected;

  const fields = extractFields(bestRoot);
  if (fields.length === 0) return notDetected;

  const confidence = Math.min(MAX_CONFIDENCE, 0.3 + 0.1 * fields.length);
  const formTitle = doc.title && doc.title.trim() ? doc.title.trim() : undefined;
  return {
    detected: true,
    confidence,
    platform: 'generic-web',
    adapterId: 'generic-web',
    formTitle,
    details: `${fields.length} field(s) found in the best form root`,
  };
}
