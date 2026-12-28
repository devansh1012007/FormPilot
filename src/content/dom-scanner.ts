/**
 * DOM scanning for the generic web form engine: locating form roots,
 * collecting controls, resolving question labels and grouping controls
 * into single normalized questions.
 */
import type { QuestionType } from '../shared/types';
import {
  cleanText,
  findLabelForId,
  getAccessibleName,
  isVisible,
  labelTextOf,
  referencedLabelText,
} from './accessibility-scanner';

/**
 * A form question discovered in the live DOM. The `controls` array carries
 * every control of a grouped question (radio / checkbox groups); for
 * single-control questions it is omitted and `element` is the control.
 */
export interface ScannedField {
  /** Primary element of the question (first control or the widget container). */
  element: HTMLElement;
  /** Normalized question type. */
  type: QuestionType;
  /** Resolved question label. */
  label: string;
  /** All controls of a grouped question (radio / checkbox groups). */
  controls?: HTMLElement[];
  /** Whether the question is required (required attr / aria-required). */
  required?: boolean;
  /** Extra hints, e.g. semantic tagging for name-like text inputs. */
  metadata?: Record<string, unknown>;
}

/** Internal grouping kind used while collecting controls. */
type ControlKind =
  | 'text'
  | 'textarea'
  | 'select'
  | 'listbox'
  | 'combobox'
  | 'slider'
  | 'spinbutton'
  | 'radio'
  | 'checkbox';

/** A group of controls that together form one question. */
interface ControlGroup {
  kind: ControlKind;
  controls: HTMLElement[];
}

/** Selector matching every interactive control the scanner understands. */
const CONTROL_SELECTOR = [
  'input',
  'textarea',
  'select',
  '[role="combobox"]',
  '[role="listbox"]',
  '[role="switch"]',
  '[role="checkbox"]',
  '[role="radio"]',
  '[role="slider"]',
  '[role="spinbutton"]',
].join(', ');

/** Input types that never represent a user-fillable question. */
const EXCLUDED_INPUT_TYPES = new Set(['hidden', 'submit', 'button', 'reset', 'image']);

/** Heading and bold elements used as nearby "question text". */
const QUESTION_TEXT_SELECTOR = 'h1, h2, h3, h4, h5, h6, b, strong';

/** Navigation button label patterns per direction. */
const NAV_PATTERNS: Record<'next' | 'previous', RegExp> = {
  next: /next|continue/i,
  previous: /back|previous|prev/i,
};

/**
 * Whether an element is a form control the scanner treats as a question:
 * excluded input types (hidden / button family) and hidden controls are
 * skipped.
 *
 * @param el - Element to check.
 * @returns True for scannable controls.
 */
export function isScannableControl(el: Element): boolean {
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    const type = (input.type || 'text').toLowerCase();
    if (EXCLUDED_INPUT_TYPES.has(type)) return false;
    if (type === 'file' && isVisible(el)) return true;
    if (type === 'file') {
      const visibleLabel = Array.from(input.labels ?? []).some((label) => isVisible(label));
      const hasAccessibleName = Boolean(
        input.getAttribute('aria-label') ||
        input.getAttribute('aria-labelledby') ||
        input.getAttribute('name') ||
        input.getAttribute('accept') ||
        input.getAttribute('title')
      );
      return visibleLabel && hasAccessibleName;
    }
  }
  return isVisible(el);
}

/**
 * Find candidate form roots on a page: every `<form>`, `[role="form"]`,
 * fieldset with at least two controls and, when no `<form>` exists, the
 * closest container of every control cluster with at least three controls.
 * Candidates are scored by control count, deduplicated to outermost roots
 * and returned best-first.
 *
 * @param doc - The document to scan.
 * @returns Form root candidates, best first (possibly empty).
 */
export function findFormRoots(doc: Document): HTMLElement[] {
  const candidates: { el: HTMLElement; kind: number; score: number }[] = [];

  const forms = Array.from(doc.querySelectorAll<HTMLElement>('form'));
  for (const form of forms) {
    candidates.push({ el: form, kind: 3, score: countControls(form) });
  }

  const roleForms = Array.from(doc.querySelectorAll<HTMLElement>('[role="form"]'));
  for (const el of roleForms) {
    candidates.push({ el, kind: 2, score: countControls(el) });
  }

  const fieldsets = Array.from(doc.querySelectorAll<HTMLElement>('fieldset'));
  for (const el of fieldsets) {
    candidates.push({ el, kind: 1, score: countControls(el) });
  }

  // Only when no <form> exists, derive container roots from control clusters.
  if (forms.length === 0) {
    const covered = (el: Element): boolean => candidates.some((c) => c.el.contains(el));
    const containers = new Set<HTMLElement>();
    for (const control of Array.from(doc.querySelectorAll<HTMLElement>(CONTROL_SELECTOR))) {
      if (!isScannableControl(control) || covered(control)) continue;
      const container = closestContainerWithControls(control);
      if (container) containers.add(container);
    }
    for (const el of containers) {
      candidates.push({ el, kind: 0, score: countControls(el) });
    }
  }

  const sorted = candidates
    .filter((c) => c.score > 0)
    .sort((a, b) => b.score - a.score || b.kind - a.kind);

  const roots: HTMLElement[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const candidate = sorted[i];
    const nestedInKeptRoot = roots.some((root) => root.contains(candidate.el));
    if (!nestedInKeptRoot) roots.push(candidate.el);
  }
  return roots;
}

/**
 * Count scannable controls inside a container.
 *
 * @param el - Container element.
 * @returns Number of scannable controls.
 */
function countControls(el: Element): number {
  return Array.from(el.querySelectorAll<HTMLElement>(CONTROL_SELECTOR)).filter(isScannableControl).length;
}

/**
 * Walk up from a control and return the closest ancestor container holding
 * at least three scannable controls (body included, `<html>` excluded).
 *
 * @param control - Control whose ancestors are walked.
 * @returns The closest qualifying container, or null.
 */
function closestContainerWithControls(control: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = control.parentElement;
  while (current) {
    if (current.tagName === 'HTML') return null;
    if (countControls(current) >= 3) return current;
    current = current.parentElement;
  }
  return null;
}

/**
 * Extract every question from a form root: native inputs, textareas,
 * selects and ARIA widgets, with controls grouped by name attribute /
 * radiogroup role into single questions.
 *
 * @param root - The form root to scan.
 * @returns Scanned fields in document order.
 */
export function extractFields(root: HTMLElement): ScannedField[] {
  const doc = root.ownerDocument;
  if (!doc) return [];

  const controls: HTMLElement[] = [];
  for (const el of Array.from(root.querySelectorAll<HTMLElement>(CONTROL_SELECTOR))) {
    if (!isScannableControl(el)) continue;
    // A listbox popup inside a combobox belongs to that combobox widget,
    // it is not its own question.
    if (el.getAttribute('role') === 'listbox' && el.closest('[role="combobox"]')) continue;
    controls.push(el);
  }

  const groups: ControlGroup[] = [];
  const radioGroupsByName = new Map<string, ControlGroup>();
  const radioGroupsByContainer = new Map<Element, ControlGroup>();
  const checkboxGroupsByName = new Map<string, ControlGroup>();

  for (const el of controls) {
    const tag = el.tagName.toUpperCase();
    if (tag === 'INPUT') {
      const type = ((el as HTMLInputElement).type || 'text').toLowerCase();
      if (type === 'radio') {
        addToRadioGroup(el, groups, radioGroupsByName, radioGroupsByContainer);
        continue;
      }
      if (type === 'checkbox') {
        addToCheckboxGroup(el, groups, checkboxGroupsByName);
        continue;
      }
      // An explicit ARIA role on a native input overrides its native kind:
      // a role=combobox text input is a dropdown-style widget, not free text.
      switch (el.getAttribute('role')) {
        case 'combobox':
          groups.push({ kind: 'combobox', controls: [el] });
          continue;
        case 'listbox':
          groups.push({ kind: 'listbox', controls: [el] });
          continue;
        case 'slider':
          groups.push({ kind: 'slider', controls: [el] });
          continue;
        case 'spinbutton':
          groups.push({ kind: 'spinbutton', controls: [el] });
          continue;
        default:
          break;
      }
      groups.push({ kind: 'text', controls: [el] });
      continue;
    }
    if (tag === 'TEXTAREA') {
      groups.push({ kind: 'textarea', controls: [el] });
      continue;
    }
    if (tag === 'SELECT') {
      groups.push({ kind: 'select', controls: [el] });
      continue;
    }

    switch (el.getAttribute('role')) {
      case 'radio':
        addToRadioGroup(el, groups, radioGroupsByName, radioGroupsByContainer);
        break;
      case 'checkbox':
      case 'switch':
        addToCheckboxGroup(el, groups, checkboxGroupsByName);
        break;
      case 'slider':
        groups.push({ kind: 'slider', controls: [el] });
        break;
      case 'spinbutton':
        groups.push({ kind: 'spinbutton', controls: [el] });
        break;
      case 'combobox':
        groups.push({ kind: 'combobox', controls: [el] });
        break;
      case 'listbox':
        groups.push({ kind: 'listbox', controls: [el] });
        break;
      default:
        groups.push({ kind: 'text', controls: [el] });
        break;
    }
  }

  return groups.map((group) => buildScannedField(group, doc));
}

/**
 * Add a radio control to its group: same `name` attribute first, then the
 * closest `[role="radiogroup"]` ancestor, else a fresh standalone group.
 */
function addToRadioGroup(
  el: HTMLElement,
  groups: ControlGroup[],
  byName: Map<string, ControlGroup>,
  byContainer: Map<Element, ControlGroup>,
): void {
  const name = el.getAttribute('name');
  const container = el.closest('[role="radiogroup"]');
  let group = (name ? byName.get(name) : undefined) ?? (container ? byContainer.get(container) : undefined);
  if (!group) {
    group = { kind: 'radio', controls: [] };
    groups.push(group);
    if (name) byName.set(name, group);
    if (container) byContainer.set(container, group);
  }
  group.controls.push(el);
}

/**
 * Add a checkbox / switch control to its group keyed by `name` attribute;
 * unnamed controls become standalone single-option groups.
 */
function addToCheckboxGroup(el: HTMLElement, groups: ControlGroup[], byName: Map<string, ControlGroup>): void {
  const name = el.getAttribute('name');
  let group = name ? byName.get(name) : undefined;
  if (!group) {
    group = { kind: 'checkbox', controls: [] };
    groups.push(group);
    if (name) byName.set(name, group);
  }
  group.controls.push(el);
}

/**
 * Build the scanned field for one control group.
 *
 * @param group - Group of controls forming one question.
 * @param doc - Owner document.
 * @returns The scanned field.
 */
function buildScannedField(group: ControlGroup, doc: Document): ScannedField {
  const primary = group.controls[0];
  const type = inferType(group);
  const label = group.controls.length > 1
    ? resolveGroupLabel(primary, doc)
    : resolveControlLabel(primary, doc);
  const required = group.controls.some(isRequiredControl) || isRequiredContainer(primary);

  const field: ScannedField = { element: primary, type, label, required };
  if (group.controls.length > 1) field.controls = group.controls;
  const metadata = buildMetadata(group, label);
  if (metadata) field.metadata = metadata;
  return field;
}

/**
 * Infer the normalized question type of a control group.
 *
 * @param group - Group of controls forming one question.
 * @returns The normalized question type.
 */
function inferType(group: ControlGroup): QuestionType {
  const primary = group.controls[0];
  switch (group.kind) {
    case 'radio':
      return 'single_choice';
    case 'checkbox':
      return 'multiple_choice';
    case 'select':
      return (primary as HTMLSelectElement).multiple ? 'multiple_choice' : 'dropdown';
    case 'listbox':
      return primary.getAttribute('aria-multiselectable') === 'true' ? 'multiple_choice' : 'dropdown';
    case 'combobox':
      return 'dropdown';
    case 'slider':
      return 'linear_scale';
    case 'spinbutton':
      return 'number';
    case 'textarea':
      return 'long_text';
    case 'text':
      return inferInputType(primary as HTMLInputElement);
  }
}

/**
 * Infer the question type of a single native input from its type attribute.
 *
 * @param input - The input element.
 * @returns The normalized question type.
 */
function inferInputType(input: HTMLInputElement): QuestionType {
  switch ((input.type || 'text').toLowerCase()) {
    case 'email':
      return 'email';
    case 'tel':
      return 'phone';
    case 'number':
      return 'number';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    case 'url':
      return 'url';
    case 'file':
      return 'file_upload';
    case 'range':
      return 'linear_scale';
    default:
      return 'short_text';
  }
}

/**
 * Resolve the label of a single control through the ladder:
 * `label[for=id]` > `aria-labelledby` > `aria-label` > fieldset legend /
 * nearby question text (closest preceding heading or bold text) >
 * `placeholder` > `title`.
 *
 * @param el - The control element.
 * @param doc - Owner document.
 * @returns The resolved label (may be empty).
 */
function resolveControlLabel(el: HTMLElement, doc: Document): string {
  const id = el.getAttribute('id');
  if (id) {
    const label = findLabelForId(doc, id);
    if (label) {
      const text = labelTextOf(label);
      if (text) return text;
    }
  }

  const labelled = referencedLabelText(el);
  if (labelled) return labelled;

  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && cleanText(ariaLabel)) return cleanText(ariaLabel);

  const legend = closestLegendText(el);
  if (legend) return legend;

  const heading = precedingQuestionText(el);
  if (heading) return heading;

  const placeholder = el.getAttribute('placeholder');
  if (placeholder && cleanText(placeholder)) return cleanText(placeholder);

  const title = el.getAttribute('title');
  if (title && cleanText(title)) return cleanText(title);

  return '';
}

/**
 * Resolve the label of a grouped question (radio / checkbox group):
 * `label[for]` of the primary control > accessible name of the group
 * container (radiogroup / group / listbox) > fieldset legend > nearby
 * question text > the primary control's own naming.
 *
 * @param primary - First control of the group.
 * @param doc - Owner document.
 * @returns The resolved label (may be empty).
 */
function resolveGroupLabel(primary: HTMLElement, doc: Document): string {
  const id = primary.getAttribute('id');
  if (id) {
    const label = findLabelForId(doc, id);
    if (label) {
      const text = labelTextOf(label);
      if (text) return text;
    }
  }

  const container = primary.closest('[role="radiogroup"], [role="group"], [role="listbox"]');
  if (container) {
    const name = referencedLabelText(container) || cleanText(container.getAttribute('aria-label') ?? '');
    if (name) return name;
  }

  const legend = closestLegendText(primary);
  if (legend) return legend;

  const heading = precedingQuestionText(primary);
  if (heading) return heading;

  const labelled = referencedLabelText(primary);
  if (labelled) return labelled;

  const ariaLabel = primary.getAttribute('aria-label');
  if (ariaLabel && cleanText(ariaLabel)) return cleanText(ariaLabel);

  const placeholder = primary.getAttribute('placeholder');
  if (placeholder && cleanText(placeholder)) return cleanText(placeholder);

  const title = primary.getAttribute('title');
  if (title && cleanText(title)) return cleanText(title);

  return '';
}

/**
 * Text of the legend of the closest fieldset ancestor.
 *
 * @param el - Control element.
 * @returns The legend text, or '' when there is no fieldset legend.
 */
function closestLegendText(el: HTMLElement): string {
  const fieldset = el.closest('fieldset');
  if (!fieldset) return '';
  const legend = Array.from(fieldset.children).find((child) => child.tagName === 'LEGEND');
  return legend ? cleanText(legend.textContent ?? '') : '';
}

/**
 * Find the closest preceding heading or bold text (the "question text")
 * before an element in document order.
 *
 * @param el - Control element.
 * @returns The question text, or '' when none is found.
 */
function precedingQuestionText(el: HTMLElement): string {
  let current: Element | null = el;
  while (current) {
    for (let sibling = current.previousElementSibling; sibling; sibling = sibling.previousElementSibling) {
      const text = lastQuestionTextWithin(sibling);
      if (text) return text;
    }
    current = current.parentElement;
    if (current && isQuestionTextElement(current)) {
      const text = cleanText(current.textContent ?? '');
      if (text) return text;
    }
  }
  return '';
}

/**
 * Whether an element is a heading or bold text element.
 *
 * @param el - Element to check.
 * @returns True for h1-h6, b and strong.
 */
function isQuestionTextElement(el: Element): boolean {
  const tag = el.tagName.toUpperCase();
  return /^H[1-6]$/.test(tag) || tag === 'B' || tag === 'STRONG';
}

/**
 * Last heading / bold text inside a subtree (closest in document order),
 * or the element itself when it is one.
 *
 * @param el - Subtree root.
 * @returns The matched text, or ''.
 */
function lastQuestionTextWithin(el: Element): string {
  if (isQuestionTextElement(el)) return cleanText(el.textContent ?? '');
  const found = el.querySelectorAll(QUESTION_TEXT_SELECTOR);
  const last = found[found.length - 1];
  return last ? cleanText(last.textContent ?? '') : '';
}

/**
 * Whether a control carries a required marker.
 *
 * @param el - Control element.
 * @returns True when required / aria-required.
 */
function isRequiredControl(el: HTMLElement): boolean {
  if (el.hasAttribute('required')) return true;
  return el.getAttribute('aria-required') === 'true';
}

/**
 * Whether the enclosing group container marks the question required.
 *
 * @param primary - First control of the group.
 * @returns True when the container has aria-required="true".
 */
function isRequiredContainer(primary: HTMLElement): boolean {
  const container = primary.closest('[role="radiogroup"], [role="group"], [role="listbox"], fieldset');
  return container?.getAttribute('aria-required') === 'true';
}

/**
 * Build extra metadata hints: text inputs whose label mentions a name
 * keep the short_text type but get a semantic "name" tag.
 *
 * @param group - Group of controls forming one question.
 * @param label - Resolved question label.
 * @returns Metadata, or undefined when there is nothing to tag.
 */
function buildMetadata(group: ControlGroup, label: string): Record<string, unknown> | undefined {
  if (group.kind === 'text' && inferInputType(group.controls[0] as HTMLInputElement) === 'short_text') {
    if (/\bname\b/i.test(label)) return { semantic: 'name' };
  }
  return undefined;
}

/**
 * Find the visible button that navigates a wizard form in the given
 * direction (label patterns: next / continue, back / previous / prev).
 *
 * @param doc - The document to scan.
 * @param direction - Navigation direction.
 * @returns The navigation button, or null.
 */
export function findNavButton(doc: Document, direction: 'next' | 'previous'): HTMLElement | null {
  const pattern = NAV_PATTERNS[direction];
  const candidates = doc.querySelectorAll<HTMLElement>(
    'button, input[type="button"], input[type="submit"], [role="button"], a[href]',
  );
  for (const el of candidates) {
    if (!isVisible(el)) continue;
    const name = getAccessibleName(el) || el.id;
    if (name && pattern.test(name)) return el;
  }
  return null;
}

/**
 * Find the form's submit button: a visible `button[type=submit]` /
 * `input[type=submit]`, else any visible button whose label matches
 * /submit|send/i.
 *
 * @param doc - The document to scan.
 * @returns The submit button, or null.
 */
export function findSubmitButton(doc: Document): HTMLElement | null {
  const explicit = Array.from(
    doc.querySelectorAll<HTMLElement>('button[type="submit"], input[type="submit"]'),
  ).filter(isVisible);
  if (explicit.length > 0) return explicit[0];

  const candidates = Array.from(
    doc.querySelectorAll<HTMLElement>('button, input[type="button"], input[type="submit"], [role="button"]'),
  ).filter(isVisible);
  return candidates.find((el) => /submit|send/i.test(getAccessibleName(el) || el.id)) ?? null;
}
