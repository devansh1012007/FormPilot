/**
 * Local DOM utilities for the Google Forms adapter.
 *
 * Everything that touches the live Google Forms DOM in a platform-specific
 * way lives here so the detector, parser, filler, navigator and validator stay
 * declarative. This module is deliberately self-contained: no imports from
 * other adapters, the content script or the engine. All DOM access is
 * defensive so the same code runs in Chrome and in the jsdom test environment.
 */
import type { NormalizedQuestion } from '../../shared';
import { sleep } from '../../shared';

// ---------------------------------------------------------------------------
// Safe selector helpers
// ---------------------------------------------------------------------------

/** querySelector that never throws: invalid selectors simply return no match. */
export function safeQuerySelector<T extends Element = Element>(root: ParentNode, selector: string): T | null {
  try {
    return root.querySelector(selector) as T | null;
  } catch {
    return null;
  }
}

/** querySelectorAll that never throws: invalid selectors return no matches. */
export function safeQuerySelectorAll<T extends Element = Element>(root: ParentNode, selector: string): T[] {
  try {
    return Array.from(root.querySelectorAll(selector)) as T[];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------
// Visibility
// ---------------------------------------------------------------------------

/** Computed style of an element, or null when the environment has no view. */
function computedStyle(el: HTMLElement): CSSStyleDeclaration | null {
  const win = el.ownerDocument?.defaultView;
  if (!win || typeof win.getComputedStyle !== 'function') return null;
  try {
    return win.getComputedStyle(el);
  } catch {
    return null;
  }
}

/** Whether an element hides itself through an inline style. */
function inlineHidden(el: HTMLElement): boolean {
  return el.style.display === 'none' || el.style.visibility === 'hidden';
}

/**
 * Best-effort visibility check that also works in jsdom: honours the hidden
 * attribute, aria-hidden, computed display/visibility and hidden ancestors.
 */
function isVisible(el: HTMLElement): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return false;
  const own = computedStyle(el);
  if (own && (own.display === 'none' || own.visibility === 'hidden')) return false;
  if (inlineHidden(el)) return false;
  let ancestor: HTMLElement | null = el.parentElement;
  while (ancestor) {
    if (ancestor.hasAttribute('hidden') || ancestor.getAttribute('aria-hidden') === 'true') return false;
    const style = computedStyle(ancestor);
    if (style && (style.display === 'none' || style.visibility === 'hidden')) return false;
    if (inlineHidden(ancestor)) return false;
    ancestor = ancestor.parentElement;
  }
  return true;
}

/**
 * All elements matching the selector that are plausibly visible to the user.
 * Google Forms keeps other sections in the DOM while hiding them, so only
 * visible elements belong to the currently active section.
 */
export function findVisibleAll<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T[] {
  return safeQuerySelectorAll<T>(root, selector).filter(isVisible);
}

/** The first visible element matching the selector, or null when there is none. */
export function findVisible<T extends HTMLElement = HTMLElement>(root: ParentNode, selector: string): T | null {
  const matches = findVisibleAll<T>(root, selector);
  return matches.length > 0 ? matches[0] : null;
}

// ---------------------------------------------------------------------------
// Interaction
// ---------------------------------------------------------------------------

/**
 * Click a control the way a user would and report whether the interaction was
 * dispatched: scroll the element into view when the environment supports it,
 * focus it, then invoke the native click.
 */
export function clickControl(el: HTMLElement): boolean {
  try {
    if (typeof el.scrollIntoView === 'function') el.scrollIntoView({ block: 'center', inline: 'nearest' });
    if (typeof el.focus === 'function') el.focus();
    el.click();
    return true;
  } catch {
    return false;
  }
}

/**
 * Set the value of an input or textarea using the native value setter (React
 * based pages such as Google Forms ignore plain `el.value = ...` assignments)
 * and then dispatch bubbling input and change events so the page notices.
 */
export function setTextValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): boolean {
  try {
    if (typeof el.focus === 'function') el.focus();
    const proto: HTMLInputElement | HTMLTextAreaElement =
      el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
    if (setter) {
      setter.call(el, value);
    } else {
      el.value = value;
    }
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  } catch {
    return false;
  }
}

/**
 * Poll a predicate until it returns true or the timeout elapses. Returns true
 * when the condition was met and false when the condition never held.
 */
export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  pollMs = 100,
): Promise<boolean> {
  const start = Date.now();
  for (;;) {
    let met = false;
    try {
      met = predicate();
    } catch {
      met = false;
    }
    if (met) return true;
    if (Date.now() - start >= timeoutMs) return false;
    await sleep(Math.max(pollMs, 5));
  }
}

/**
 * Accessible label of an element: the explicit aria-label first, the trimmed
 * text content as the fallback.
 */
export function getAccessibleText(el: Element): string {
  const label = el.getAttribute('aria-label');
  if (label && label.trim() !== '') return label.trim();
  return (el.textContent ?? '').trim();
}

// ---------------------------------------------------------------------------
// Google Forms structural helpers
// ---------------------------------------------------------------------------

/** All listitem questions currently in the document, visible or hidden. */
export function getListitems(doc: Document): HTMLElement[] {
  return safeQuerySelectorAll<HTMLElement>(doc, 'div[role="listitem"]');
}

/**
 * The listitem questions of the currently visible section. Google Forms
 * renders one section at a time and hides the remaining listitems.
 */
export function getVisibleListitems(doc: Document): HTMLElement[] {
  return getListitems(doc).filter(isVisible);
}

/**
 * Read the question heading of a listitem: the title text without the
 * trailing required asterisk, plus whether the question is marked required.
 * Required markers supported: a '*' inside the heading text, an element whose
 * aria-label mentions "Required", or a leaf element whose only content is '*'.
 */
export function readQuestionTitle(listitem: HTMLElement): { title: string; required: boolean } {
  const heading = safeQuerySelector<HTMLElement>(listitem, 'div[role="heading"]');
  const rawText = (heading?.textContent ?? '').replace(/\s+/g, ' ').trim();
  let required = rawText.includes('*');
  if (!required) {
    required = Array.from(listitem.querySelectorAll('[aria-label]')).some((el) =>
      /\brequired\b/i.test(el.getAttribute('aria-label') ?? ''),
    );
  }
  if (!required) {
    required = Array.from(listitem.querySelectorAll('*')).some(
      (el) => el.children.length === 0 && (el.textContent ?? '').trim() === '*',
    );
  }
  const title = rawText
    .replace(/[\s*]+$/u, '')
    .replace(/\s+/g, ' ')
    .trim();
  return { title, required };
}

/** Whether the listitem is marked as a required question. */
export function isListitemRequired(listitem: HTMLElement): boolean {
  return readQuestionTitle(listitem).required;
}

/**
 * Whether the listitem currently holds an answer: any checked radio or
 * checkbox, any selected dropdown option, or a non-empty text field. Text
 * inputs embedded in choice controls (the "Other" input) only count through
 * their parent control being checked.
 */
export function isListitemAnswered(listitem: HTMLElement): boolean {
  const checked = listitem.querySelector(
    '[role="radio"][aria-checked="true"], [role="checkbox"][aria-checked="true"], [role="option"][aria-selected="true"]',
  );
  if (checked) return true;
  const fields = safeQuerySelectorAll<HTMLInputElement | HTMLTextAreaElement>(listitem, 'input, textarea');
  for (const field of fields) {
    if (field.closest('[role="radio"], [role="checkbox"], [role="option"]')) continue;
    const type = (field.getAttribute('type') ?? 'text').toLowerCase();
    if (type === 'hidden' || type === 'submit' || type === 'button' || type === 'file') continue;
    if (field.value.trim() !== '') return true;
  }
  return false;
}

/**
 * Accessible label of a choice control or option: prefer the explicit
 * aria-label, fall back to an embedded image's alt text, then to the trimmed
 * inner text. Trailing colons (Google Forms "Other:") are stripped.
 */
export function readOptionLabel(control: Element): string {
  const ariaLabel = control.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim() !== '') return ariaLabel.trim().replace(/[\s:]+$/u, '');
  const img = safeQuerySelector<HTMLImageElement>(control, 'img');
  const alt = img?.getAttribute('alt');
  if (alt && alt.trim() !== '') return alt.trim();
  return (control.textContent ?? '').trim().replace(/[\s:]+$/u, '');
}

/**
 * The primary text entry control of a listitem: an input (skipping file,
 * radio, checkbox, hidden and button inputs) or a textarea, ignoring text
 * inputs embedded inside choice controls (the Google Forms "Other" input).
 */
export function findTextInput(listitem: HTMLElement): HTMLInputElement | HTMLTextAreaElement | null {
  const fields = safeQuerySelectorAll<HTMLInputElement | HTMLTextAreaElement>(listitem, 'input, textarea');
  for (const field of fields) {
    const type = (field.getAttribute('type') ?? 'text').toLowerCase();
    if (field.tagName === 'INPUT' && ['file', 'radio', 'checkbox', 'hidden', 'submit', 'button'].includes(type)) continue;
    if (field.closest('[role="radio"], [role="checkbox"]')) continue;
    return field;
  }
  return null;
}

/**
 * Rows of a Google Forms grid: explicit role="row" elements or table rows,
 * with a fallback to radiogroup children for grid renderings where each row
 * is its own radiogroup.
 */
export function getGridRows(grid: Element): HTMLElement[] {
  const explicit = safeQuerySelectorAll<HTMLElement>(grid, '[role="row"], tr');
  if (explicit.length > 0) return explicit;
  return safeQuerySelectorAll<HTMLElement>(grid, '[role="radiogroup"]');
}

/**
 * Title of the currently visible section: the first role="heading" with
 * aria-level 2 (or an h2) that lives outside question listitems.
 */
export function getSectionTitle(doc: Document): string | undefined {
  const headings = safeQuerySelectorAll<HTMLElement>(doc, 'div[role="heading"][aria-level="2"], h2');
  for (const heading of headings) {
    if (heading.closest('div[role="listitem"]')) continue;
    const text = (heading.textContent ?? '').trim();
    if (text !== '') return text;
  }
  return undefined;
}

/**
 * Title of the whole form: the level-1 heading, the document title, or the
 * text of the first <title> element.
 */
export function getFormTitle(doc: Document): string | undefined {
  const heading = safeQuerySelector<HTMLElement>(doc, 'div[role="heading"][aria-level="1"]');
  const fromHeading = (heading?.textContent ?? '').trim();
  if (fromHeading !== '') return fromHeading;
  const fromDocTitle = (doc.title ?? '').trim();
  if (fromDocTitle !== '') return fromDocTitle;
  const titleEl = safeQuerySelector<HTMLTitleElement>(doc, 'title');
  const fromTitleEl = (titleEl?.textContent ?? '').trim();
  return fromTitleEl !== '' ? fromTitleEl : undefined;
}

/**
 * Re-locate the listitem element a normalized question was extracted from:
 * first via its data-item-id, then via the capture-time index among visible
 * listitems (for questions that had no data-item-id), then via the full
 * locator selector.
 */
export function resolveListitem(doc: Document, question: NormalizedQuestion): HTMLElement | null {
  const byId = safeQuerySelector<HTMLElement>(doc, `div[role="listitem"][data-item-id="${question.id}"]`);
  if (byId) return byId;
  const index = question.locator.metadata?.listitemIndex;
  if (typeof index === 'number' && index >= 0) {
    const items = getVisibleListitems(doc);
    if (index < items.length) return items[index];
  }
  if (question.locator.selector) {
    const match = safeQuerySelector<HTMLElement>(doc, question.locator.selector);
    const listitem = match?.closest('div[role="listitem"]');
    if (listitem instanceof HTMLElement) return listitem;
  }
  return null;
}
