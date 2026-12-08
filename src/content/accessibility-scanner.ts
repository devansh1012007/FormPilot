/**
 * Accessibility helpers used by the generic web form engine.
 *
 * Everything in this module is dependency-free so it can be inlined into
 * the single-file content script bundle. The helpers approximate the
 * browser's accessibility tree: accessible names, implicit (tag-based)
 * ARIA roles and cheap visibility checks that also work in jsdom, where
 * no layout engine exists.
 */

/** Roles whose own text content commonly is their accessible name. */
const TEXT_BEARING_ROLES = new Set(['button', 'option', 'link']);

/**
 * Collapse all whitespace runs (including non-breaking spaces) and trim.
 *
 * @param text - Raw text to clean.
 * @returns The cleaned text.
 */
export function cleanText(text: string): string {
  return text.replace(/[\s\u00a0]+/g, ' ').trim();
}

/**
 * Best-effort "visible text" of an element: prefers `innerText` when the
 * runtime implements it and falls back to `textContent` (jsdom has no
 * `innerText`).
 *
 * @param el - Element whose text should be read.
 * @returns The cleaned visible text.
 */
function elementText(el: Element): string {
  const inner = (el as HTMLElement).innerText;
  if (typeof inner === 'string' && cleanText(inner).length > 0) return cleanText(inner);
  return cleanText(el.textContent ?? '');
}

/**
 * Text content of a `<label>` element (controls inside contribute no text).
 *
 * @param label - The label element.
 * @returns The cleaned label text.
 */
export function labelTextOf(label: Element): string {
  return cleanText(label.textContent ?? '');
}

/**
 * Find the `<label for="...">` element bound to an element id.
 *
 * @param doc - Document to search.
 * @param id - Value of the target element's id attribute.
 * @returns The bound label, or null.
 */
export function findLabelForId(doc: Document, id: string): Element | null {
  const labels = doc.querySelectorAll('label');
  for (const label of labels) {
    if ((label as HTMLLabelElement).htmlFor === id) return label;
  }
  return null;
}

/**
 * Concatenated text of the elements referenced by `aria-labelledby`.
 *
 * @param el - Element carrying the aria-labelledby attribute.
 * @returns The concatenated text, or '' when missing or empty.
 */
export function referencedLabelText(el: Element): string {
  const attr = el.getAttribute('aria-labelledby');
  if (!attr) return '';
  const parts: string[] = [];
  for (const id of attr.split(/\s+/)) {
    if (!id) continue;
    const ref = el.ownerDocument?.getElementById(id);
    if (ref) {
      const text = elementText(ref);
      if (text) parts.push(text);
    }
  }
  return parts.join(' ');
}

/**
 * Compute the accessible name of an element using the practical ladder:
 * `aria-labelledby` (concatenated referenced ids) > `aria-label` > the bound
 * `label[for]` > the closest wrapping `<label>` > own text of text-bearing
 * controls (buttons / options / links) > `placeholder` > `title`.
 *
 * The wrapping-label rung extends the standard ladder because label-wrapped
 * radios and checkboxes are the most common real-world naming pattern.
 *
 * @param el - Element whose accessible name is needed.
 * @returns The accessible name, or '' when the element has none.
 */
export function getAccessibleName(el: Element): string {
  const labelled = referencedLabelText(el);
  if (labelled) return labelled;

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && cleanText(ariaLabel)) return cleanText(ariaLabel);

  const id = el.getAttribute('id');
  if (id && el.ownerDocument) {
    const label = findLabelForId(el.ownerDocument, id);
    if (label) {
      const text = labelTextOf(label);
      if (text) return text;
    }
  }

  const wrapping = el.closest('label');
  if (wrapping) {
    const text = labelTextOf(wrapping);
    if (text) return text;
  }

  const role = el.getAttribute('role') ?? getImplicitRole(el);
  if (role != null && TEXT_BEARING_ROLES.has(role)) {
    const text = elementText(el);
    if (text) return text;
    const value = (el as HTMLButtonElement).value;
    if (typeof value === 'string' && cleanText(value)) return cleanText(value);
  }

  const placeholder = el.getAttribute('placeholder');
  if (placeholder && cleanText(placeholder)) return cleanText(placeholder);

  const title = el.getAttribute('title');
  if (title && cleanText(title)) return cleanText(title);

  return '';
}

/**
 * Map an element's tag and native attributes to its implicit ARIA role
 * (ignoring an explicit `role` attribute).
 *
 * @param el - Element to inspect.
 * @returns The implicit role, or undefined when the element has none.
 */
export function getImplicitRole(el: Element): string | undefined {
  const tag = el.tagName.toUpperCase();
  if (tag === 'INPUT') {
    const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
    switch (type) {
      case 'checkbox':
        return 'checkbox';
      case 'radio':
        return 'radio';
      case 'range':
        return 'slider';
      case 'number':
        return 'spinbutton';
      case 'button':
      case 'submit':
      case 'reset':
      case 'image':
        return 'button';
      case 'search':
        return 'searchbox';
      case 'email':
      case 'tel':
      case 'url':
      case 'text':
        return el.hasAttribute('list') ? 'combobox' : 'textbox';
      default:
        return undefined;
    }
  }
  if (tag === 'TEXTAREA') return 'textbox';
  if (tag === 'SELECT') {
    const multiple = el.hasAttribute('multiple') || Number(el.getAttribute('size') ?? '1') > 1;
    return multiple ? 'listbox' : 'combobox';
  }
  if (tag === 'BUTTON') return 'button';
  if (tag === 'A' && el.hasAttribute('href')) return 'link';
  if (tag === 'OPTION') return 'option';
  return undefined;
}

/**
 * Whether an element is currently presented to the user.
 *
 * Checks aria-hidden / hidden attributes, computed `display` / `visibility`,
 * `offsetParent` and client rects. When no layout engine is available
 * (jsdom), falls back to DOM-level hidden checks up the ancestor chain.
 *
 * @param el - Element to check.
 * @returns True when the element is considered visible.
 */
export function isVisible(el: Element): boolean {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  if (el.hasAttribute('hidden')) return false;

  try {
    const view = el.ownerDocument?.defaultView;
    if (view && typeof view.getComputedStyle === 'function') {
      const style = view.getComputedStyle(el);
      if (style.display === 'none' || style.visibility === 'hidden') return false;
    }
  } catch {
    // Computed styles unavailable (detached element or exotic runtime); continue.
  }

  const htmlEl = el as HTMLElement;
  // Loose comparison on purpose: offsetParent is null in jsdom and undefined
  // on non-HTML elements; both mean "no layout information".
  if (htmlEl.offsetParent != null) return true;

  try {
    if (typeof el.getClientRects === 'function' && el.getClientRects().length > 0) return true;
  } catch {
    // No layout information available.
  }

  // No layout engine (jsdom): fall back to DOM-level hidden checks.
  return !hasHiddenAncestor(el);
}

/**
 * Walk the ancestor chain looking for inline-hidden or aria-hidden markup.
 *
 * @param el - Element whose ancestor chain is checked (element included).
 * @returns True when a hidden ancestor was found.
 */
function hasHiddenAncestor(el: Element): boolean {
  let current: Element | null = el;
  while (current) {
    if (current.getAttribute('aria-hidden') === 'true') return true;
    if (current.hasAttribute('hidden')) return true;
    const style = (current as HTMLElement).style;
    if (style && style.display === 'none') return true;
    current = current.parentElement;
  }
  return false;
}
