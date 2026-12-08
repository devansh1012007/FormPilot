/**
 * Generic web form extraction: normalizes the best form root into the
 * universal form model with robust CSS locators for every question.
 */
import type {
  AdapterCapabilities,
  BrowserContext,
  FieldLocator,
  FormOption,
  NormalizedForm,
  NormalizedQuestion,
  QuestionConstraints,
} from '../../shared/types';
import { generateId } from '../../shared/utils';
import { extractFields, findFormRoots, isScannableControl } from '../../content/dom-scanner';
import { cleanText, getAccessibleName } from '../../content/accessibility-scanner';
import type { ScannedField } from '../../content/dom-scanner';

/** Capabilities the generic engine declares for every normalized form. */
export const GENERIC_CAPABILITIES: AdapterCapabilities = {
  navigation: true,
  previousNavigation: false,
  conditionalQuestions: false,
  fileUpload: true,
  submission: true,
  validation: true,
  imageQuestions: false,
  dynamicQuestions: true,
};

/** Question types that expose selectable options. */
const CHOICE_TYPES = new Set([
  'single_choice',
  'multiple_choice',
  'dropdown',
  'likert',
  'rating',
  'ranking',
  'single_choice_grid',
  'multiple_choice_grid',
]);

/**
 * Extract and normalize the form rooted at the best form root of the page.
 * Produces a single section ('section-0') with one question per scanned
 * field, ids derived from control id / name attributes, options for choice
 * groups and constraints from control attributes.
 *
 * @param context - Browser context of the active page.
 * @returns The normalized form.
 */
export async function extractGenericForm(context: BrowserContext): Promise<NormalizedForm> {
  const doc = context.getDocument();
  if (!doc) throw new Error('document unavailable in browser context');

  const roots = findFormRoots(doc);
  const root = roots[0] ?? doc.body;
  const fields = extractFields(root);

  const usedIds = new Set<string>();
  const questions = fields.map((field, index) => buildQuestion(field, index, doc, usedIds));

  const title = cleanText(doc.title) || cleanText(doc.querySelector('h1')?.textContent ?? '');

  return {
    id: generateId('form'),
    platform: 'generic-web',
    url: context.url,
    title: title || undefined,
    sections: [{ id: 'section-0', questions }],
    capabilities: GENERIC_CAPABILITIES,
  };
}

/**
 * Resolve every visible, scannable control matched by a CSS selector.
 * Used by both the parser (option lists) and the filler (interaction) so
 * both sides always see the same control set.
 *
 * @param selector - CSS selector of the question's control set.
 * @param scope - Search scope (defaults to the whole document).
 * @returns Matching controls in document order.
 */
export function findControlsBySelector(selector: string, scope: Document | HTMLElement = document): HTMLElement[] {
  try {
    return Array.from(scope.querySelectorAll<HTMLElement>(selector)).filter(isScannableControl);
  } catch {
    // Invalid selector: treat as no match rather than crashing the fill.
    return [];
  }
}

/**
 * Build one normalized question from a scanned field.
 *
 * @param field - The scanned field.
 * @param index - Position of the field (used for fallback titles).
 * @param doc - Owner document (for selector building).
 * @param usedIds - Set of already used question ids (for de-duplication).
 * @returns The normalized question.
 */
function buildQuestion(
  field: ScannedField,
  index: number,
  doc: Document,
  usedIds: Set<string>,
): NormalizedQuestion {
  const el = field.element;
  const baseId = el.id || el.getAttribute('name') || generateId('q');
  const id = uniqueId(baseId, usedIds);
  const locator = buildLocator(field, doc);
  const matches = findControlsBySelector(locator.selector ?? '', doc);
  const options = buildOptions(field, id, matches);
  const constraints = readConstraints(field.controls ?? [el]);

  const question: NormalizedQuestion = {
    id,
    title: field.label || `Question ${index + 1}`,
    type: field.type,
    required: field.required ?? false,
    locator,
  };
  if (options) question.options = options;
  if (constraints) question.constraints = constraints;
  if (field.metadata) question.metadata = field.metadata;
  return question;
}

/**
 * Make a question id unique within one extraction.
 *
 * @param base - Preferred id.
 * @param usedIds - Ids already handed out.
 * @returns A unique id.
 */
function uniqueId(base: string, usedIds: Set<string>): string {
  let candidate = base;
  let suffix = 2;
  while (usedIds.has(candidate)) {
    candidate = `${base}-${suffix}`;
    suffix += 1;
  }
  usedIds.add(candidate);
  return candidate;
}

/**
 * Build a robust CSS locator for a question: #id when unique, else a
 * [name="..."] group selector, an ARIA container + role selector, a
 * comma-joined selector list, or an nth-of-type path.
 *
 * @param field - The scanned field.
 * @param doc - Owner document.
 * @returns The field locator with strategy 'css'.
 */
function buildLocator(field: ScannedField, doc: Document): FieldLocator {
  const el = field.element;
  const controls = field.controls ?? [el];

  // A listbox question addresses its option elements.
  if (el.getAttribute('role') === 'listbox') {
    return { strategy: 'css', selector: `${selectorFor(el, doc)} [role="option"]`, index: 0 };
  }

  if (controls.length > 1) {
    const name = el.getAttribute('name');
    if (name && controls.every((control) => control.getAttribute('name') === name)) {
      return { strategy: 'css', selector: `[name="${escapeAttributeValue(name)}"]`, index: 0 };
    }
    const radiogroup = el.closest('[role="radiogroup"]');
    if (radiogroup && controls.every((control) => radiogroup.contains(control))) {
      return { strategy: 'css', selector: `${selectorFor(radiogroup, doc)} [role="radio"]`, index: 0 };
    }
    return { strategy: 'css', selector: controls.map((control) => selectorFor(control, doc)).join(', '), index: 0 };
  }

  const selector = selectorFor(el, doc);
  const matches = findControlsBySelector(selector, doc);
  const index = Math.max(0, matches.indexOf(el));
  return { strategy: 'css', selector, index };
}

/**
 * Build a unique CSS selector for an element: #id / [id="..."] when the id
 * is unique, else an nth-of-type path up to the nearest unique-id ancestor.
 *
 * @param el - Element to address.
 * @param doc - Owner document.
 * @returns A CSS selector matching the element.
 */
function selectorFor(el: Element, doc: Document): string {
  const id = el.getAttribute('id');
  if (id) {
    const idSel = idSelector(id, doc);
    if (idSel) return idSel;
  }

  const parts: string[] = [];
  let current: Element | null = el;
  while (current) {
    const currentId = current.getAttribute('id');
    if (currentId) {
      const idSel = idSelector(currentId, doc);
      if (idSel) {
        parts.unshift(idSel);
        break;
      }
    }
    const tag = current.tagName.toLowerCase();
    const parent: HTMLElement | null = current.parentElement;
    if (!parent) {
      parts.unshift(tag);
      break;
    }
    let nthOfSameType = 0;
    for (const child of Array.from(parent.children)) {
      if (child.tagName === current.tagName) nthOfSameType += 1;
      if (child === current) break;
    }
    parts.unshift(`${tag}:nth-of-type(${nthOfSameType})`);
    current = parent;
  }
  return parts.join(' > ');
}

/**
 * Selector for an id when it is unique in the document. Prefers the #id
 * form for identifier-safe ids, else an attribute selector.
 *
 * @param id - The id attribute value.
 * @param doc - Owner document.
 * @returns The selector, or null when the id is not unique.
 */
function idSelector(id: string, doc: Document): string | null {
  try {
    const matches = doc.querySelectorAll(`[id="${escapeAttributeValue(id)}"]`);
    if (matches.length !== 1) return null;
  } catch {
    return null;
  }
  return /^[A-Za-z][A-Za-z0-9_-]*$/.test(id) ? `#${id}` : `[id="${escapeAttributeValue(id)}"]`;
}

/**
 * Escape a value for safe embedding in a quoted CSS attribute selector.
 *
 * @param value - Raw attribute value.
 * @returns The escaped value.
 */
function escapeAttributeValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

/**
 * Build the option list of a choice question from the scanned controls or
 * the locator's match set.
 *
 * @param field - The scanned field.
 * @param questionId - Id of the owning question (used for option ids).
 * @param matches - Controls matched by the question's locator.
 * @returns Options, or undefined when the question has no fixed options.
 */
function buildOptions(
  field: ScannedField,
  questionId: string,
  matches: HTMLElement[],
): FormOption[] | undefined {
  const el = field.element;

  if (el instanceof HTMLSelectElement) {
    return Array.from(el.options).map((option, i) => ({
      id: `${questionId}-opt-${i}`,
      label: cleanText(option.text),
      value: option.value,
    }));
  }

  if (el.getAttribute('role') === 'combobox') {
    // Combobox choices are dynamic (typed or picked from a popup / datalist).
    const listId = el.getAttribute('aria-controls') || el.getAttribute('aria-owns') || el.getAttribute('list');
    const list = listId ? el.ownerDocument?.getElementById(listId) : null;
    if (list) {
      const options = Array.from(list.querySelectorAll<HTMLElement>('option, [role="option"]'));
      if (options.length > 0) {
        return options.map((option, i) => ({
          id: `${questionId}-opt-${i}`,
          label: getAccessibleName(option) || cleanText(option.textContent ?? ''),
          value: option.getAttribute('value') ?? option.id ?? undefined,
        }));
      }
    }
    return undefined;
  }

  if (el.getAttribute('role') === 'listbox') {
    // The locator addresses the listbox's visible option elements.
    return matches.map((option, i) => ({
      id: `${questionId}-opt-${i}`,
      label: getAccessibleName(option) || cleanText(option.textContent ?? ''),
      value: option.getAttribute('value') ?? option.id ?? undefined,
    }));
  }

  if (CHOICE_TYPES.has(field.type)) {
    const controls = field.controls && field.controls.length > 0 ? field.controls : [el];
    // Prefer the locator match set when it aligns with the scanned group so
    // option ids, order and the filler's control set stay in sync.
    const source = matches.length === controls.length ? matches : controls;
    return source.map((control, i) => ({
      id: `${questionId}-opt-${i}`,
      label:
        getAccessibleName(control) ||
        cleanText(control.getAttribute('value') ?? '') ||
        control.id ||
        `Option ${i + 1}`,
      value: control.getAttribute('value') ?? control.id ?? undefined,
    }));
  }

  return undefined;
}

/**
 * Read value constraints (minlength / maxlength / min / max / pattern, plus
 * aria-valuemin / aria-valuemax) from the question's controls.
 *
 * @param controls - Controls of the question.
 * @returns The constraints, or undefined when none apply.
 */
function readConstraints(controls: HTMLElement[]): QuestionConstraints | undefined {
  let minLength: number | undefined;
  let maxLength: number | undefined;
  let minimum: number | undefined;
  let maximum: number | undefined;
  let pattern: string | undefined;

  for (const el of controls) {
    minLength ??= parseNumberAttribute(el, 'minlength');
    maxLength ??= parseNumberAttribute(el, 'maxlength');
    minimum ??= parseNumberAttribute(el, 'min', 'aria-valuemin');
    maximum ??= parseNumberAttribute(el, 'max', 'aria-valuemax');
    pattern ??= el.getAttribute('pattern') ?? undefined;
  }

  const constraints: QuestionConstraints = {};
  if (minLength !== undefined) constraints.minLength = minLength;
  if (maxLength !== undefined) constraints.maxLength = maxLength;
  if (minimum !== undefined) constraints.minimum = minimum;
  if (maximum !== undefined) constraints.maximum = maximum;
  if (pattern !== undefined) constraints.pattern = pattern;
  return Object.keys(constraints).length > 0 ? constraints : undefined;
}

/**
 * Parse the first numeric attribute of an element.
 *
 * @param el - Element carrying the attribute.
 * @param names - Attribute names to try, in order.
 * @returns The parsed number, or undefined.
 */
function parseNumberAttribute(el: HTMLElement, ...names: string[]): number | undefined {
  for (const name of names) {
    const raw = el.getAttribute(name);
    if (raw != null && raw.trim() !== '') {
      const parsed = Number(raw);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}
