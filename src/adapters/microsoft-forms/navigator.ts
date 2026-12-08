/**
 * Section navigation and form state snapshots for Microsoft Forms.
 *
 * MS Forms pages are React-rendered: navigation re-renders the question list.
 * The navigator therefore clicks the accessible Back/Next button and then
 * polls until the set of question items actually changed (or a 5s timeout),
 * instead of assuming the page switched after a fixed delay.
 */
import type { FormState, NavigationResult } from '../../shared';
import { getActiveDocument } from './context';
import {
  clickControl,
  getAccessibleText,
  isElementVisible,
  isQuestionItemAnswered,
  isQuestionItemRequired,
  waitForCondition,
} from './dom-helpers';

/** How long to wait for the question set to change after a navigation click. */
const NAVIGATION_TIMEOUT_MS = 5000;
/** Poll interval while waiting for the new page to render. */
const NAVIGATION_POLL_MS = 100;

/** Accessible-text patterns for the next button, strongest first. */
const NEXT_PATTERNS: RegExp[] = [/^\s*(next|continue)\s*$/i, /\b(next|continue)\b/i];
/** Accessible-text patterns for the previous button, strongest first. */
const PREVIOUS_PATTERNS: RegExp[] = [/^\s*(back|previous)\s*$/i, /\b(back|previous)\b/i];
/** Accessible-text pattern for the submit button. */
const SUBMIT_PATTERN = /\bsubmit\b/i;

/**
 * Navigate to the next or previous MS Forms page.
 *
 * @returns success only when a navigation button existed, was enabled, and
 * the question set observably changed after clicking it.
 */
export async function navigateMicrosoftForms(direction: 'next' | 'previous'): Promise<NavigationResult> {
  const doc = getActiveDocument();
  if (!doc) return { success: false, message: 'no active document context' };

  const button = findNavigationButton(doc, direction);
  if (!button) return { success: false, message: `no ${direction} button found on the current page` };
  if (isButtonDisabled(button)) {
    return { success: false, message: `the ${direction} button is disabled` };
  }

  const before = questionSetSignature(doc);
  clickControl(button);
  const changed = await waitForCondition(
    () => questionSetSignature(doc) !== before,
    NAVIGATION_TIMEOUT_MS,
    NAVIGATION_POLL_MS,
  );
  if (!changed) {
    return {
      success: false,
      formChanged: false,
      message: `clicked the ${direction} button but the question set did not change`,
    };
  }
  return { success: true, formChanged: true, message: `navigated ${direction}` };
}

/**
 * Snapshot the current interactive state of the visible MS Forms page:
 * answered/required counts, available navigation actions and the position
 * from the progress indicator when one is rendered.
 */
export async function getMicrosoftFormState(): Promise<FormState> {
  const doc = getActiveDocument();
  if (!doc) {
    return {
      sectionIndex: 0,
      totalSections: 1,
      answeredCount: 0,
      requiredRemaining: 0,
      canGoNext: false,
      canGoPrevious: false,
      canSubmit: false,
    };
  }

  const items = Array.from(doc.querySelectorAll('[data-automation-id="questionItem"]')).filter(isElementVisible);
  let answeredCount = 0;
  let requiredRemaining = 0;
  for (const item of items) {
    const answered = isQuestionItemAnswered(item);
    if (answered) answeredCount += 1;
    else if (isQuestionItemRequired(item)) requiredRemaining += 1;
  }

  const progress = readProgress(doc);
  const sectionTitleEl = doc.querySelector('[data-automation-id="sectionTitle"]') ?? doc.querySelector('h1');
  const currentSectionTitle = sectionTitleEl ? getAccessibleText(sectionTitleEl) || undefined : undefined;

  return {
    sectionIndex: progress.sectionIndex,
    totalSections: progress.totalSections,
    ...(currentSectionTitle ? { currentSectionTitle } : {}),
    answeredCount,
    requiredRemaining,
    canGoNext: hasEnabledNavigationButton(doc, 'next'),
    canGoPrevious: hasEnabledNavigationButton(doc, 'previous'),
    canSubmit: hasEnabledSubmitButton(doc),
  };
}

// ---------------------------------------------------------------------------
// Internal helpers
// ---------------------------------------------------------------------------

/** Find the first visible navigation button for a direction. */
function findNavigationButton(doc: Document, direction: 'next' | 'previous'): HTMLButtonElement | null {
  const patterns = direction === 'next' ? NEXT_PATTERNS : PREVIOUS_PATTERNS;
  const buttons = Array.from(doc.querySelectorAll('button')).filter(isElementVisible);
  for (const pattern of patterns) {
    const match = buttons.find((button) => pattern.test(getAccessibleText(button)));
    if (match) return match;
  }
  return null;
}

/** True when the direction button exists and is usable. */
function hasEnabledNavigationButton(doc: Document, direction: 'next' | 'previous'): boolean {
  const button = findNavigationButton(doc, direction);
  return !!button && !isButtonDisabled(button);
}

/** True when an enabled submit button exists. */
function hasEnabledSubmitButton(doc: Document): boolean {
  const submit = Array.from(doc.querySelectorAll('button'))
    .filter(isElementVisible)
    .find((button) => SUBMIT_PATTERN.test(getAccessibleText(button)));
  return !!submit && !isButtonDisabled(submit);
}

/** True for the disabled attribute or aria-disabled="true". */
function isButtonDisabled(button: HTMLButtonElement): boolean {
  if (button.disabled) return true;
  return button.getAttribute('aria-disabled') === 'true';
}

/**
 * Signature of the visible question set (id anchors + titles). MS Forms
 * re-renders on navigation, so a page change alters the signature.
 */
function questionSetSignature(doc: Document): string {
  return Array.from(doc.querySelectorAll('[data-automation-id="questionItem"]'))
    .map((item) => {
      const titleEl = item.querySelector('[data-automation-id="questionTitle"]');
      return `${item.getAttribute('aria-labelledby') ?? ''}|${item.id}|${getAccessibleText(titleEl)}`;
    })
    .join('||');
}

/**
 * Read the page position from a progress indicator ("Page 2 of 5" text or a
 * progressBar with aria-valuenow/aria-valuemax). Defaults to 0/1.
 */
function readProgress(doc: Document): { sectionIndex: number; totalSections: number } {
  const bodyText = doc.body ? getAccessibleText(doc.body) : '';
  const textMatch = /page\s+(\d+)\s+of\s+(\d+)/i.exec(bodyText);
  if (textMatch) {
    const current = Number(textMatch[1]);
    const total = Number(textMatch[2]);
    if (Number.isFinite(current) && Number.isFinite(total) && total >= 1) {
      return { sectionIndex: clamp(current - 1, total), totalSections: total };
    }
  }
  const bar = doc.querySelector('[data-automation-id="progressBar"]');
  if (bar) {
    const current = Number(bar.getAttribute('aria-valuenow') ?? '');
    const total = Number(bar.getAttribute('aria-valuemax') ?? '');
    if (Number.isFinite(current) && Number.isFinite(total) && current >= 1 && total >= 1) {
      return { sectionIndex: clamp(current - 1, total), totalSections: total };
    }
  }
  return { sectionIndex: 0, totalSections: 1 };
}

/** Clamp a zero-based section index into [0, total - 1]. */
function clamp(index: number, total: number): number {
  return Math.min(Math.max(index, 0), Math.max(total - 1, 0));
}
