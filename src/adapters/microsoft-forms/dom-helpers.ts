/**
 * DOM primitives for the Microsoft Forms adapter.
 *
 * Microsoft Forms renders a dynamic React frontend: DOM nodes are replaced on
 * nearly every interaction, so nothing here caches element references. Every
 * helper re-queries the live document, and state changes are confirmed by
 * polling observable attributes (aria-checked, aria-pressed, input.checked)
 * instead of waiting on fixed delays.
 */
import { normalizeText, similarity, sleep } from '../../shared';
import type { NormalizedQuestion } from '../../shared';

/** A group of radio inputs that share the same `name` attribute. */
export type RadioGroup = {
  /** Shared `name` attribute ('' when the platform omits it). */
  name: string;
  /** Radio inputs of the group in document order. */
  inputs: HTMLInputElement[];
};

/**
 * Platform-specific metadata the parser stores on `FieldLocator.metadata`
 * (and mirrors on `NormalizedQuestion.metadata`) for every question item.
 */
export type QuestionLocatorMetadata = {
  /** Zero-based position of the question item among the extracted items. */
  questionIndex: number;
  /** Derived question id (aria-labelledby anchor id, element id, or index). */
  questionId: string;
  /** Question title text captured at extraction time. */
  titleText: string;
  /** Id of the title element referenced by aria-labelledby, when present. */
  ariaLabelledby?: string;
  /** Shared `name` attribute for choice questions, when present. */
  groupName?: string;
};

/** Read a string value out of an untyped metadata record. */
export function readStringMetadata(
  source: Record<string, unknown> | undefined,
  key: string,
): string | undefined {
  const value = source?.[key];
  return typeof value === 'string' ? value : undefined;
}

/** Read a number value out of an untyped metadata record. */
export function readNumberMetadata(
  source: Record<string, unknown> | undefined,
  key: string,
): number | undefined {
  const value = source?.[key];
  return typeof value === 'number' ? value : undefined;
}

/** Read a string array value out of an untyped metadata record. */
export function readStringArrayMetadata(
  source: Record<string, unknown> | undefined,
  key: string,
): string[] {
  const value = source?.[key];
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : [];
}

/**
 * Best-effort visibility check that works both in real browsers and in jsdom
 * (which has no layout engine, so geometry-based checks always report zero).
 * Relies on the hidden attribute plus inline and computed styles.
 */
export function isElementVisible(el: Element): boolean {
  if (el.hasAttribute('hidden')) return false;
  let current: Element | null = el;
  while (current) {
    if (current.hasAttribute('hidden')) return false;
    const style = current.getAttribute('style') ?? '';
    if (/(^|;)\s*display\s*:\s*none/i.test(style)) return false;
    if (/(^|;)\s*visibility\s*:\s*hidden/i.test(style)) return false;
    current = current.parentElement;
  }
  const win = getRealmWindow(el);
  if (win) {
    try {
      const computed = win.getComputedStyle(el);
      if (computed.display === 'none' || computed.visibility === 'hidden' || computed.opacity === '0') {
        return false;
      }
    } catch {
      // getComputedStyle is unavailable for detached nodes; assume visible.
    }
  }
  return true;
}

/** Query the first visible element matching `selector` under `root`. */
export function findVisible(root: Document | Element, selector: string): Element | null {
  for (const candidate of Array.from(root.querySelectorAll(selector))) {
    if (isElementVisible(candidate)) return candidate;
  }
  return null;
}

/** Query all visible elements matching `selector` under `root`, in order. */
export function findVisibleAll(root: Document | Element, selector: string): Element[] {
  return Array.from(root.querySelectorAll(selector)).filter(isElementVisible);
}

/**
 * Simulate a full user click on a control.
 *
 * Dispatches the pointer/mouse prelude React components listen for, then
 * triggers exactly one activation click via the native `HTMLElement.click()`
 * (which toggles radios/checkboxes and bubbles in both Chrome and jsdom).
 */
export function clickControl(el: Element): void {
  const win = getRealmWindow(el);
  if (win) {
    dispatch(win, el, 'pointerdown', win.PointerEvent);
    dispatch(win, el, 'mousedown', win.MouseEvent);
  }
  focusIfNativelyFocusable(el);
  if (win) {
    dispatch(win, el, 'pointerup', win.PointerEvent);
    dispatch(win, el, 'mouseup', win.MouseEvent);
  }
  const clickable = el as Partial<HTMLElement>;
  if (typeof clickable.click === 'function') {
    clickable.click();
    return;
  }
  if (win) dispatch(win, el, 'click', win.MouseEvent);
}

/**
 * Set the value of an input/textarea the React-safe way: through the native
 * value setter (bypassing React's instance-level value tracker) followed by
 * bubbling `input` and `change` events.
 *
 * @returns true when the value was applied and is readable back.
 */
export function setTextValue(el: Element, value: string): boolean {
  const win = getRealmWindow(el);
  if (!win) return false;
  const isTextArea = el.tagName === 'TEXTAREA';
  const isInput = el.tagName === 'INPUT';
  if (!isTextArea && !isInput) return false;
  const proto = isTextArea ? win.HTMLTextAreaElement.prototype : win.HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  try {
    if (setter) setter.call(el, value);
    else (el as HTMLInputElement).value = value;
  } catch {
    (el as HTMLInputElement).value = value;
  }
  el.dispatchEvent(new win.Event('input', { bubbles: true }));
  el.dispatchEvent(new win.Event('change', { bubbles: true }));
  return (el as HTMLInputElement).value === value;
}

/**
 * Poll `predicate` every `pollMs` until it returns true or `timeoutMs`
 * elapses. The predicate is evaluated immediately before the first sleep so
 * synchronous state changes resolve without delay.
 *
 * @returns true when the condition was met within the timeout.
 */
export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  pollMs = 100,
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  if (safeEvaluate(predicate)) return true;
  while (Date.now() < deadline) {
    await sleep(pollMs);
    if (safeEvaluate(predicate)) return true;
  }
  return false;
}

/**
 * Compute the accessible label of an element: aria-label, aria-labelledby
 * targets, alt text, title, then normalized text content.
 */
export function getAccessibleText(el: Element | null | undefined): string {
  if (!el) return '';
  const ariaLabel = el.getAttribute('aria-label');
  if (ariaLabel && ariaLabel.trim()) return ariaLabel.replace(/\s+/g, ' ').trim();
  const labelledby = el.getAttribute('aria-labelledby');
  if (labelledby && el.ownerDocument) {
    const parts = labelledby
      .split(/\s+/)
      .map((id) => el.ownerDocument?.getElementById(id))
      .filter((referenced): referenced is HTMLElement => !!referenced)
      .map((referenced) => inlineText(referenced));
    const joined = parts.join(' ').replace(/\s+/g, ' ').trim();
    if (joined) return joined;
  }
  const alt = el.getAttribute('alt');
  if (alt && alt.trim()) return alt.replace(/\s+/g, ' ').trim();
  const title = el.getAttribute('title');
  if (title && title.trim()) return title.replace(/\s+/g, ' ').trim();
  return inlineText(el);
}

/** Group all radio inputs under `scope` by their `name` attribute. */
export function groupRadiosByName(scope: Element): RadioGroup[] {
  const groups = new Map<string, HTMLInputElement[]>();
  for (const radio of Array.from(scope.querySelectorAll<HTMLInputElement>('input[type="radio"]'))) {
    const name = radio.name ?? '';
    const existing = groups.get(name);
    if (existing) existing.push(radio);
    else groups.set(name, [radio]);
  }
  return Array.from(groups.entries()).map(([name, inputs]) => ({ name, inputs }));
}

/** True when a custom (non-native) control exposes a selected state. */
export function isControlSelected(control: Element): boolean {
  const pressed = control.getAttribute('aria-pressed');
  if (pressed === 'true') return true;
  const checked = control.getAttribute('aria-checked');
  if (checked === 'true') return true;
  const cls = control.getAttribute('class') ?? '';
  return /(^|\s)((is-)?(selected|checked|active))(\s|$)/i.test(cls);
}

/**
 * Find the interactive rating controls of a question item. Uses the dedicated
 * rating/nps automation container when present; otherwise accepts any set of
 * at least three role=button/radio controls whose accessible label is a bare
 * number (star ratings, NPS scales).
 */
export function findRatingControls(item: Element): Element[] {
  const host = item.querySelector('[data-automation-id="ratingQuestion"], [data-automation-id="npsQuestion"]');
  const scope = host ?? item;
  const buttons = Array.from(scope.querySelectorAll('[role="button"], [role="radio"]'));
  if (host) return buttons;
  const numeric = buttons.filter((button) => /^\d+$/.test(getAccessibleText(button)));
  return numeric.length >= 3 ? numeric : [];
}

/** True when the question item is marked required (asterisk or aria-required). */
export function isQuestionItemRequired(item: Element): boolean {
  if (item.querySelector('[aria-required="true"], [data-automation-id="requiredStar"]')) return true;
  const titleEl = item.querySelector('[data-automation-id="questionTitle"]');
  return /\*\s*$/.test(getAccessibleText(titleEl));
}

/**
 * True when the question item currently holds an answer. Likert grids count
 * as answered only when every radio row has a selection.
 */
export function isQuestionItemAnswered(item: Element): boolean {
  const groups = groupRadiosByName(item);
  if (groups.length > 1) return groups.every((group) => group.inputs.some((radio) => radio.checked));
  if (groups.length === 1) return groups[0].inputs.some((radio) => radio.checked);

  const checkboxes = Array.from(item.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  if (checkboxes.length > 0) return checkboxes.some((box) => box.checked);

  const selects = Array.from(item.querySelectorAll<HTMLSelectElement>('select'));
  if (selects.length > 0) return selects.some((select) => select.value.trim() !== '');

  const buttons = Array.from(item.querySelectorAll('[role="button"], [role="radio"]'));
  if (
    buttons.length > 0 &&
    (item.querySelector('[data-automation-id="ratingQuestion"], [data-automation-id="npsQuestion"]') !== null ||
      buttons.length >= 3)
  ) {
    return buttons.some(isControlSelected);
  }

  const textControls = Array.from(
    item.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>(
      'input[type="text"], input[type="email"], input[type="url"], input[type="number"], ' +
        'input[type="tel"], input[type="date"], input[type="time"], input:not([type]), textarea',
    ),
  );
  return textControls.some((control) => (control.value ?? '').trim() !== '');
}

/**
 * Re-resolve the question item backing `question` in the live document.
 *
 * MS Forms re-renders constantly, so this walks the current question items and
 * matches them against the metadata captured at extraction time, strongest
 * anchor first: aria-labelledby target, element id, the stored CSS selector,
 * the title text (exact then fuzzy), and finally the extraction index.
 */
export function resolveQuestionItem(doc: Document, question: NormalizedQuestion): Element | null {
  const items = Array.from(doc.querySelectorAll('[data-automation-id="questionItem"]')).filter(isElementVisible);
  if (items.length === 0) return null;

  const rawMeta = question.locator.metadata;
  const labelledbyId = readStringMetadata(rawMeta, 'ariaLabelledby');
  if (labelledbyId) {
    const byAnchor = items.find((item) =>
      (item.getAttribute('aria-labelledby') ?? '')
        .split(/\s+/)
        .includes(labelledbyId),
    );
    if (byAnchor) return byAnchor;
  }

  const storedQuestionId = readStringMetadata(rawMeta, 'questionId');
  if (storedQuestionId) {
    const byId = items.find((item) => item.id === storedQuestionId);
    if (byId) return byId;
  }

  if (question.locator.strategy === 'css' && question.locator.selector) {
    try {
      const candidate = doc.querySelector(question.locator.selector);
      if (candidate && candidate.getAttribute('data-automation-id') === 'questionItem') return candidate;
    } catch {
      // Stale/invalid selector — fall through to the weaker heuristics.
    }
  }

  const storedTitle = readStringMetadata(rawMeta, 'titleText') ?? question.title;
  const wantedTitle = normalizeText(storedTitle);
  const byTitle = items.find((item) => {
    const titleEl = item.querySelector('[data-automation-id="questionTitle"]');
    return normalizeText(getAccessibleText(titleEl)) === wantedTitle;
  });
  if (byTitle) return byTitle;

  const fuzzyTitle = items.find((item) => {
    const titleEl = item.querySelector('[data-automation-id="questionTitle"]');
    return similarity(getAccessibleText(titleEl), question.title) >= 0.75;
  });
  if (fuzzyTitle) return fuzzyTitle;

  const index = readNumberMetadata(rawMeta, 'questionIndex') ?? question.locator.index;
  if (typeof index === 'number' && index >= 0 && index < items.length) return items[index] ?? null;
  return null;
}

/** Read the visible Microsoft Forms page title (formTitle div or h1). */
export function readMicrosoftFormTitle(doc: Document | null): string | undefined {
  if (!doc) return undefined;
  const titleEl =
    (doc.querySelector('[data-automation-id="formTitle"]') as Element | null) ??
    doc.querySelector('h1');
  const text = titleEl ? getAccessibleText(titleEl) : '';
  return text || undefined;
}

// ---------------------------------------------------------------------------
// Realm plumbing
// ---------------------------------------------------------------------------

/** The window type that carries the DOM constructors (Window alone lacks them). */
type RealmWindow = Window & typeof globalThis;

/**
 * Resolve the window an element belongs to (for event constructors and
 * prototypes), tolerating documents detached from their default view.
 */
export function getRealmWindow(el: Element): RealmWindow | null {
  const win = el.ownerDocument?.defaultView ?? null;
  if (win) return win as RealmWindow;
  return typeof window !== 'undefined' ? (window as RealmWindow) : null;
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Dispatch an event of `ctor` when that constructor exists in the realm. */
function dispatch(win: RealmWindow, el: Element, type: string, ctor: unknown): void {
  if (typeof ctor !== 'function') return;
  const EventCtor = ctor as new (type: string, init: EventInit) => Event;
  el.dispatchEvent(new EventCtor(type, { bubbles: true, cancelable: true }));
}

/** Focus natively focusable controls so focus-based React handlers fire. */
function focusIfNativelyFocusable(el: Element): void {
  const tag = el.tagName;
  const focusable =
    tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || tag === 'BUTTON' || tag === 'A' || el.hasAttribute('tabindex');
  if (!focusable) return;
  const focusableEl = el as Partial<HTMLElement>;
  if (typeof focusableEl.focus === 'function') {
    try {
      focusableEl.focus();
    } catch {
      // Detached nodes cannot be focused.
    }
  }
}

/** Normalized text content (innerText when available, textContent otherwise). */
function inlineText(el: Element): string {
  const inner = (el as HTMLElement).innerText;
  const text = typeof inner === 'string' ? inner : (el.textContent ?? '');
  return text.replace(/\s+/g, ' ').trim();
}

/** Evaluate a predicate, treating throws as false. */
function safeEvaluate(predicate: () => boolean): boolean {
  try {
    return predicate();
  } catch {
    return false;
  }
}
