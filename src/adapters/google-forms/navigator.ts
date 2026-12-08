/**
 * Google Forms section navigation and form state snapshotting.
 *
 * Google Forms renders one section at a time; the Next / Continue / Submit
 * buttons advance the form and Back / Previous return to the earlier
 * section. Navigation is only considered successful when the set of visible
 * questions actually changed after the click.
 */
import type { FormState, NavigationResult } from '../../shared';
import { getActiveDocument } from './context-store';
import {
  clickControl,
  getAccessibleText,
  getSectionTitle,
  getVisibleListitems,
  isListitemAnswered,
  isListitemRequired,
  safeQuerySelectorAll,
  waitForCondition,
} from './dom-helpers';

/** Accessible-text pattern of buttons that advance the form. */
const NEXT_BUTTON_PATTERN = /next|submit|continue/i;
/** Accessible-text pattern of buttons that go back one section. */
const PREVIOUS_BUTTON_PATTERN = /back|previous/i;
/** How long to wait for the visible questions to change after a click. */
const NAVIGATION_CHANGE_TIMEOUT_MS = 5000;
/** Poll interval while waiting for the form to change. */
const NAVIGATION_POLL_MS = 100;

/** Find the Google Forms navigation button for a direction. */
function findNavigationButton(doc: Document, direction: 'next' | 'previous'): HTMLElement | null {
  const pattern = direction === 'next' ? NEXT_BUTTON_PATTERN : PREVIOUS_BUTTON_PATTERN;
  const buttons = safeQuerySelectorAll<HTMLElement>(doc, '[role="button"]');
  for (const button of buttons) {
    const text = getAccessibleText(button);
    if (text !== '' && pattern.test(text)) return button;
  }
  return null;
}

/** Find the submit button (the final way forward on the last section). */
function findSubmitButton(doc: Document): HTMLElement | null {
  const buttons = safeQuerySelectorAll<HTMLElement>(doc, '[role="button"]');
  const submit = buttons.find((button) => /submit/i.test(getAccessibleText(button)));
  return submit ?? null;
}

/** Whether a control is disabled via aria-disabled. */
function isDisabled(el: HTMLElement): boolean {
  return el.getAttribute('aria-disabled') === 'true';
}

/** Stable fingerprint of the currently visible questions. */
function visibleItemsFingerprint(doc: Document): string {
  return getVisibleListitems(doc)
    .map((item) => {
      const id = item.getAttribute('data-item-id');
      if (id) return id;
      const heading = item.querySelector('div[role="heading"]');
      return `#${(heading?.textContent ?? '').trim().slice(0, 40)}`;
    })
    .join('|');
}

/**
 * Move to the next or previous section of the visible Google Form. The click
 * is only reported as a change when the set of visible questions differs
 * afterwards; a button that does not change anything (for example Submit on a
 * single-section form, which unloads the page) still reports success.
 */
export async function navigateGoogleForms(direction: 'next' | 'previous'): Promise<NavigationResult> {
  const doc = getActiveDocument();
  if (!doc) {
    return { success: false, message: 'no active browser context — run detect or extractForm first' };
  }
  const button = findNavigationButton(doc, direction);
  if (!button) return { success: false, message: `${direction} button not found` };
  if (isDisabled(button)) return { success: false, message: `${direction} button is disabled` };

  const before = visibleItemsFingerprint(doc);
  if (!clickControl(button)) return { success: false, message: `failed to click the ${direction} button` };

  const changed = await waitForCondition(
    () => visibleItemsFingerprint(doc) !== before,
    NAVIGATION_CHANGE_TIMEOUT_MS,
    NAVIGATION_POLL_MS,
  );
  if (changed) return { success: true, formChanged: true };
  return { success: true, formChanged: false, message: 'navigation clicked but the visible questions did not change' };
}

/**
 * Snapshot the interactive state of the visible section. Google Forms does
 * not expose the total number of sections in the DOM of the active page, so
 * sectionIndex is 0 and totalSections is 1 (unknown per page).
 */
export async function getGoogleFormState(): Promise<FormState> {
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

  const items = getVisibleListitems(doc);
  let answeredCount = 0;
  let requiredRemaining = 0;
  for (const item of items) {
    if (isListitemAnswered(item)) {
      answeredCount += 1;
    } else if (isListitemRequired(item)) {
      requiredRemaining += 1;
    }
  }

  const nextButton = findNavigationButton(doc, 'next');
  const previousButton = findNavigationButton(doc, 'previous');
  const submitButton = findSubmitButton(doc);

  return {
    sectionIndex: 0,
    totalSections: 1,
    currentSectionTitle: getSectionTitle(doc),
    answeredCount,
    requiredRemaining,
    canGoNext: nextButton !== null && !isDisabled(nextButton),
    canGoPrevious: previousButton !== null && !isDisabled(previousButton),
    canSubmit: submitButton !== null && !isDisabled(submitButton),
  };
}
