/**
 * Module-level browser context for the Microsoft Forms adapter.
 *
 * Microsoft Forms is a React application that mutates the DOM constantly, so
 * the adapter never caches elements — only the {@link BrowserContext} that
 * provides access to the live document. `detect` and `extractForm` set the
 * context; fill / validate / navigate operations read it back on every call.
 */
import type { BrowserContext } from '../../shared';

/** The context most recently set by detect() / extractForm(). */
let currentContext: BrowserContext | null = null;

/** Store the context the adapter should operate against. */
export function setBrowserContext(context: BrowserContext): void {
  currentContext = context;
}

/** Return the most recently set browser context (or null). */
export function getBrowserContext(): BrowserContext | null {
  return currentContext;
}

/**
 * Resolve the document all DOM operations should run against: the document of
 * the stored browser context, falling back to the ambient `document` when the
 * adapter runs inside a content script (or a jsdom test) without a prior
 * detect/extract call.
 */
export function getActiveDocument(): Document | null {
  const doc = currentContext?.getDocument() ?? null;
  if (doc) return doc;
  return typeof document !== 'undefined' ? document : null;
}
