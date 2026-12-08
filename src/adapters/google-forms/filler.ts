/**
 * Google Forms field interaction: translate a normalized answer into clicks
 * and keystrokes on the live Google Forms DOM and then verify the interaction
 * actually stuck by re-reading the DOM.
 *
 * Option resolution follows the contract: explicit optionIds win; otherwise
 * the answer text (string, string[] or number) is matched against option
 * labels, first exactly (after normalization) and then fuzzily with a label
 * similarity of at least 0.75.
 */
import type { FillResult, FormOption, NormalizedAnswer, NormalizedQuestion } from '../../shared';
import { normalizeText, similarity } from '../../shared';
import { getActiveDocument } from './context-store';
import {
  clickControl,
  findTextInput,
  getGridRows,
  readOptionLabel,
  resolveListitem,
  safeQuerySelector,
  safeQuerySelectorAll,
  setTextValue,
  waitForCondition,
} from './dom-helpers';

/** Label similarity that counts as a match when no exact label matched. */
const MATCH_THRESHOLD = 0.75;
/** How long to wait for a control state to settle after an interaction. */
const VERIFY_TIMEOUT_MS = 1500;
/** Poll interval while verifying a control state. */
const VERIFY_POLL_MS = 50;

/** Fill a single Google Forms question with a normalized answer. */
export async function fillGoogleField(question: NormalizedQuestion, answer: NormalizedAnswer): Promise<FillResult> {
  const doc = getActiveDocument();
  if (!doc) return failure(question.id, 'no active browser context — run detect or extractForm first');
  const listitem = resolveListitem(doc, question);
  if (!listitem) return failure(question.id, `question element for "${question.id}" not found in DOM`);

  switch (question.type) {
    case 'single_choice':
    case 'linear_scale':
      return fillSingleChoice(listitem, question, answer);
    case 'multiple_choice':
      return fillMultipleChoice(listitem, question, answer);
    case 'dropdown':
      return fillDropdown(listitem, question, answer);
    case 'single_choice_grid':
      return fillGrid(listitem, question, answer, false);
    case 'multiple_choice_grid':
      return fillGrid(listitem, question, answer, true);
    case 'short_text':
    case 'long_text':
    case 'email':
    case 'phone':
    case 'number':
    case 'date':
    case 'time':
    case 'url':
      return fillText(listitem, question, answer);
    case 'file_upload':
      return failure(question.id, 'file upload answers need binary content and cannot be attached through the DOM');
    default:
      return failure(question.id, 'unsupported question type');
  }
}

/** Build a failed fill result with a clear message. */
function failure(questionId: string, message: string): FillResult {
  return { questionId, success: false, verified: false, message };
}

/** The answer as a list of string tokens ('' when no value was provided). */
function answerTokens(answer: NormalizedAnswer): string[] {
  const value = answer.value;
  if (value === null || value === undefined) return [];
  if (Array.isArray(value)) return value.map((entry) => String(entry));
  return [String(value)];
}

/**
 * The tokens used for option matching: explicit optionIds when provided,
 * otherwise the answer value tokens.
 */
function resolveTokens(question: NormalizedQuestion, answer: NormalizedAnswer): string[] {
  if (answer.optionIds && answer.optionIds.length > 0) return [...answer.optionIds];
  return answerTokens(answer);
}

/** Match one token against an option by exact normalized label or id/value. */
function matchOptionByLabel(options: FormOption[], token: string): FormOption | null {
  const normalizedToken = normalizeText(token);
  for (const option of options) {
    if (normalizeText(option.label) === normalizedToken) return option;
    if (option.value !== undefined && normalizeText(option.value) === normalizedToken) return option;
    if (option.id === token) return option;
  }
  let best: FormOption | null = null;
  let bestScore = 0;
  for (const option of options) {
    const score = similarity(token, option.label);
    if (score > bestScore) {
      bestScore = score;
      best = option;
    }
  }
  return bestScore >= MATCH_THRESHOLD ? best : null;
}

/**
 * Resolve which options an answer refers to. Returns the matched options plus
 * the tokens that could not be matched.
 */
function resolveOptionTargets(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): { matched: FormOption[]; unmatched: string[]; tokens: string[] } {
  const options = question.options ?? [];
  const tokens = resolveTokens(question, answer);
  const matched: FormOption[] = [];
  const unmatched: string[] = [];
  for (const token of tokens) {
    const option = matchOptionByLabel(options, token);
    if (option) {
      matched.push(option);
    } else {
      unmatched.push(token);
    }
  }
  return { matched, unmatched, tokens };
}

/**
 * Find the DOM control that represents an option: by data-value, then by
 * exact label, then by label similarity.
 */
function findControlByOption(
  root: HTMLElement,
  selector: string,
  option: FormOption,
): HTMLElement | null {
  const controls = safeQuerySelectorAll<HTMLElement>(root, selector);
  const identifiers = [option.value, option.id].filter(
    (value): value is string => typeof value === 'string' && value !== '',
  );
  for (const control of controls) {
    const dataValue = control.getAttribute('data-value');
    if (dataValue !== null && identifiers.includes(dataValue)) return control;
  }
  for (const control of controls) {
    if (normalizeText(readOptionLabel(control)) === normalizeText(option.label)) return control;
  }
  let best: HTMLElement | null = null;
  let bestScore = 0;
  for (const control of controls) {
    const score = similarity(readOptionLabel(control), option.label);
    if (score > bestScore) {
      bestScore = score;
      best = control;
    }
  }
  return bestScore >= MATCH_THRESHOLD ? best : null;
}

/** Click a radio and wait until the platform marks it aria-checked. */
async function clickAndVerifyChecked(control: HTMLElement): Promise<boolean> {
  if (!clickControl(control)) return false;
  return waitForCondition(() => control.getAttribute('aria-checked') === 'true', VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
}

/** Fill a single choice or linear scale question by clicking the matched radio. */
async function fillSingleChoice(
  listitem: HTMLElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const { matched, unmatched, tokens } = resolveOptionTargets(question, answer);
  if (tokens.length === 0) return failure(question.id, 'no answer provided');
  if (matched.length === 0) {
    return failure(question.id, `no matching option for answer "${unmatched.join('", "')}"`);
  }
  const option = matched[0];
  const radio = findControlByOption(listitem, '[role="radio"]', option);
  if (!radio) return failure(question.id, `option control not found in DOM for "${option.label}"`);

  const otherInput = safeQuerySelector<HTMLInputElement>(radio, 'input[type="text"]');
  let otherMessage: string | undefined;
  if (otherInput instanceof HTMLInputElement) {
    const otherText = answerTokens(answer)[0] ?? '';
    if (otherText.trim() !== '' && !setTextValue(otherInput, otherText)) {
      otherMessage = 'option selected but the "Other" text could not be set';
    }
  }

  const verified = await clickAndVerifyChecked(radio);
  if (!verified) {
    return failure(question.id, `clicking option "${option.label}" did not register (aria-checked did not become true)`);
  }
  return { questionId: question.id, success: true, verified: true, message: otherMessage };
}

/** Fill a multiple choice question by clicking every matched checkbox. */
async function fillMultipleChoice(
  listitem: HTMLElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const { matched, unmatched, tokens } = resolveOptionTargets(question, answer);
  if (tokens.length === 0) return failure(question.id, 'no answer provided');
  if (matched.length === 0) {
    return failure(question.id, `no matching option for answer "${unmatched.join('", "')}"`);
  }

  const controls: HTMLElement[] = [];
  for (const option of matched) {
    const control = findControlByOption(listitem, '[role="checkbox"]', option);
    if (!control) return failure(question.id, `option control not found in DOM for "${option.label}"`);
    if (!controls.includes(control)) controls.push(control);
  }
  for (const control of controls) {
    if (!clickControl(control)) return failure(question.id, `failed to click the checkbox for "${optionLabelOf(control)}"`);
  }
  const verified = await waitForCondition(
    () => controls.every((control) => control.getAttribute('aria-checked') === 'true'),
    VERIFY_TIMEOUT_MS,
    VERIFY_POLL_MS,
  );
  if (!verified) {
    return failure(question.id, 'checkbox clicks did not register (aria-checked did not become true)');
  }
  const message =
    unmatched.length > 0
      ? `selected ${matched.length} option(s); unmatched entries: ${unmatched.join(', ')}`
      : undefined;
  return { questionId: question.id, success: true, verified: true, message };
}

/** Accessible label of a control, for messages only. */
function optionLabelOf(control: HTMLElement): string {
  return readOptionLabel(control);
}

/** Fill a dropdown question: open the listbox, then click the matching option. */
async function fillDropdown(
  listitem: HTMLElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const { matched, unmatched, tokens } = resolveOptionTargets(question, answer);
  if (tokens.length === 0) return failure(question.id, 'no answer provided');
  if (matched.length === 0) {
    return failure(question.id, `no matching option for answer "${unmatched.join('", "')}"`);
  }
  const listbox = safeQuerySelector<HTMLElement>(listitem, '[role="listbox"]');
  if (!listbox) return failure(question.id, 'dropdown listbox not found in DOM');
  const option = matched[0];
  const optionEl = findControlByOption(listitem, '[role="option"]', option);
  if (!optionEl) return failure(question.id, `dropdown option not found in DOM for "${option.label}"`);

  clickControl(listbox);
  if (!clickControl(optionEl)) {
    return failure(question.id, `failed to click the dropdown option "${option.label}"`);
  }
  const verified = await waitForCondition(
    () => optionEl.getAttribute('aria-selected') === 'true',
    VERIFY_TIMEOUT_MS,
    VERIFY_POLL_MS,
  );
  if (!verified) {
    return failure(question.id, `selecting dropdown option "${option.label}" did not register`);
  }
  return { questionId: question.id, success: true, verified: true };
}

/** Column labels of a grid question from its metadata, derived from the DOM as fallback. */
function gridColumnLabels(question: NormalizedQuestion, firstRow: HTMLElement | null): string[] {
  const fromMetadata = question.locator.metadata?.gridColumnLabels;
  if (Array.isArray(fromMetadata) && fromMetadata.every((entry) => typeof entry === 'string')) {
    return fromMetadata as string[];
  }
  if (!firstRow) return [];
  return safeQuerySelectorAll<HTMLElement>(firstRow, '[role="radio"], [role="checkbox"]').map((cell) =>
    readOptionLabel(cell),
  );
}

/** Match a row token against the grid row options; returns the row index or -1. */
function matchGridRow(options: FormOption[], token: string): number {
  const normalizedToken = normalizeText(token);
  for (let i = 0; i < options.length; i++) {
    const option = options[i];
    if (option.id === token || option.value === token) return i;
    if (normalizeText(option.label) === normalizedToken) return i;
  }
  let best = -1;
  let bestScore = 0;
  options.forEach((option, i) => {
    const score = similarity(token, option.label);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return bestScore >= MATCH_THRESHOLD ? best : -1;
}

/** Match a column token against the grid column labels; returns the column index or -1. */
function matchGridColumn(columnLabels: string[], token: string): number {
  const normalizedToken = normalizeText(token);
  for (let i = 0; i < columnLabels.length; i++) {
    if (normalizeText(columnLabels[i]) === normalizedToken) return i;
  }
  let best = -1;
  let bestScore = 0;
  columnLabels.forEach((label, i) => {
    const score = similarity(token, label);
    if (score > bestScore) {
      bestScore = score;
      best = i;
    }
  });
  return bestScore >= MATCH_THRESHOLD ? best : -1;
}

/**
 * Fill a grid question. The answer tokens are consumed as row/column pairs:
 * a single_choice_grid takes exactly one pair, a multiple_choice_grid takes
 * any even number of tokens (row, column, row, column, ...).
 */
async function fillGrid(
  listitem: HTMLElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  multiple: boolean,
): Promise<FillResult> {
  const grid = safeQuerySelector<HTMLElement>(listitem, '[role="grid"], table');
  if (!grid) return failure(question.id, 'grid not found in DOM');
  const rows = getGridRows(grid).filter((row) => row.querySelector('[role="radio"], [role="checkbox"]'));
  if (rows.length === 0) return failure(question.id, 'grid rows not found in DOM');

  const tokens = resolveTokens(question, answer);
  if (tokens.length === 0) return failure(question.id, 'no answer provided');
  if (multiple) {
    if (tokens.length < 2 || tokens.length % 2 !== 0) {
      return failure(question.id, 'multiple-choice grid answers must be row/column pairs');
    }
  } else if (tokens.length < 2) {
    return failure(question.id, 'grid answer requires a row and a column');
  }

  const columnLabels = gridColumnLabels(question, rows[0] ?? null);
  const cells: HTMLElement[] = [];
  for (let i = 0; i + 1 < tokens.length; i += 2) {
    const rowToken = tokens[i];
    const columnToken = tokens[i + 1];
    const rowIndex = matchGridRow(question.options ?? [], rowToken);
    if (rowIndex < 0 || rowIndex >= rows.length) {
      return failure(question.id, `no matching grid row for "${rowToken}"`);
    }
    const columnIndex = matchGridColumn(columnLabels, columnToken);
    if (columnIndex < 0) {
      return failure(question.id, `no matching grid column for "${columnToken}"`);
    }
    const rowCells = safeQuerySelectorAll<HTMLElement>(rows[rowIndex], '[role="radio"], [role="checkbox"]');
    const cell = rowCells[columnIndex];
    if (!cell) return failure(question.id, 'grid cell not found in DOM');
    cells.push(cell);
  }

  for (const cell of cells) {
    if (!clickControl(cell)) return failure(question.id, 'failed to click the grid cell');
  }
  const verified = await waitForCondition(
    () => cells.every((cell) => cell.getAttribute('aria-checked') === 'true'),
    VERIFY_TIMEOUT_MS,
    VERIFY_POLL_MS,
  );
  if (!verified) {
    return failure(question.id, 'grid cell clicks did not register (aria-checked did not become true)');
  }
  return { questionId: question.id, success: true, verified: true };
}

/** Fill a text question by typing the answer and verifying the input value. */
async function fillText(
  listitem: HTMLElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const field = findTextInput(listitem);
  if (!field) return failure(question.id, 'text input not found in DOM');

  const value = answer.value;
  const text =
    value === null || value === undefined ? '' : Array.isArray(value) ? value.join(', ') : String(value);
  if (text === '') return failure(question.id, 'no answer value provided');
  if (!setTextValue(field, text)) return failure(question.id, 'failed to set the text value');

  const nonEmpty = field.value.trim() !== '';
  const normalizedEqual =
    typeof value === 'string' ? normalizeText(field.value) === normalizeText(value) : true;
  const verified = nonEmpty && normalizedEqual;
  const message = verified ? undefined : 'value was set but the input content does not match the answer';
  return { questionId: question.id, success: true, verified, message };
}
