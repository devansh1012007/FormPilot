/**
 * Module-level storage for the BrowserContext the Google Forms adapter is
 * currently operating on.
 *
 * The FormAdapter contract passes a context only to detect() and
 * extractForm(); the fillField / validateField / navigate / getFormState entry
 * points act on the live DOM afterwards. The most recent context is remembered
 * here so those entry points can resolve the active document without extra
 * plumbing (and without circular imports between the adapter modules).
 */
import type { BrowserContext } from '../../shared';

/** The most recent BrowserContext handed to the adapter, if any. */
let currentContext: BrowserContext | undefined;

/** Remember the context of the page the adapter is currently working on. */
export function setBrowserContext(context: BrowserContext): void {
  currentContext = context;
}

/** The most recent BrowserContext handed to the adapter, if any. */
export function getBrowserContext(): BrowserContext | undefined {
  return currentContext;
}

/**
 * Resolve the Document the adapter should act on: the document of the stored
 * context when available, otherwise the ambient document (as available inside
 * a content script). Returns null when no document is reachable at all.
 */
export function getActiveDocument(): Document | null {
  const doc = currentContext?.getDocument();
  if (doc) return doc;
  if (typeof document !== 'undefined') return document;
  return null;
}
