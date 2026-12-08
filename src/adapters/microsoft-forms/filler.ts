/**
 * Field filling for the Microsoft Forms adapter.
 *
 * Every fill re-resolves the question item in the live DOM from its locator
 * metadata (MS Forms re-renders constantly), matches the answer against the
 * question's options (ids first, then exact text, then >= 0.75 similarity),
 * interacts with the native controls and finally polls for the observable
 * state change (input.checked, aria-pressed) instead of sleeping blindly.
 */
import type { FillResult, FormOption, NormalizedAnswer, NormalizedQuestion } from '../../shared';
import { normalizeText, similarity } from '../../shared';
import { getActiveDocument } from './context';
import {
  clickControl,
  findRatingControls,
  getAccessibleText,
  getRealmWindow,
  groupRadiosByName,
  isControlSelected,
  isElementVisible,
  readStringArrayMetadata,
  readStringMetadata,
  resolveQuestionItem,
  setTextValue,
  waitForCondition,
} from './dom-helpers';

/** How long to poll a control for its state change after clicking. */
const VERIFY_TIMEOUT_MS = 1500;
/** Poll interval for state changes. */
const VERIFY_POLL_MS = 50;
/** Minimum word similarity to accept a fuzzy option label match. */
const OPTION_MATCH_THRESHOLD = 0.75;
/** Minimum word similarity to accept a fuzzy likert row/column match. */
const LIKERT_MATCH_THRESHOLD = 0.75;

/**
 * Fill a single Microsoft Forms question with a normalized answer.
 *
 * @returns a FillResult; `verified` is true only when the DOM was re-read and
 * confirmed to hold the expected value.
 */
export async function fillMicrosoftField(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const doc = getActiveDocument();
  if (!doc) return failure(question.id, 'no active document context');
  const item = resolveQuestionItem(doc, question);
  if (!item) return failure(question.id, 'question item not found in the current DOM');

  switch (question.type) {
    case 'single_choice':
      return fillSingleChoice(item, question, answer);
    case 'multiple_choice':
      return fillMultipleChoice(item, question, answer);
    case 'rating':
      return fillRating(item, question, answer);
    case 'likert':
      return fillLikert(item, question, answer);
    case 'dropdown':
      return fillDropdown(item, question, answer);
    case 'short_text':
    case 'long_text':
    case 'email':
    case 'url':
    case 'number':
    case 'phone':
    case 'address':
    case 'date':
    case 'time':
      return fillText(item, question, answer);
    case 'file_upload':
      return failure(question.id, 'file uploads need a real file picker and cannot be filled automatically');
    case 'ranking':
      return failure(question.id, 'ranking questions use drag-and-drop reordering and cannot be filled yet');
    default:
      return failure(question.id, `unsupported question type "${question.type}"`);
  }
}

// ---------------------------------------------------------------------------
// Choice questions
// ---------------------------------------------------------------------------

/** Fill a single-choice (radio) question. */
async function fillSingleChoice(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const options = question.options ?? [];
  const radios = Array.from(item.querySelectorAll<HTMLInputElement>('input[type="radio"]'));
  if (radios.length === 0) return failure(question.id, 'no radio inputs found for the choice question');

  const texts = answerTexts(answer);
  let selected: FormOption | undefined;
  if (answer.optionIds?.length) {
    selected = options.find((option) => option.id === answer.optionIds?.[0]);
    if (!selected) return failure(question.id, `no option with id "${answer.optionIds[0]}"`);
  } else {
    if (texts.length === 0) return failure(question.id, 'answer has no value');
    selected = matchOptionByText(options, texts[0]);
  }

  const otherOptionId = readStringMetadata(question.metadata, 'otherOptionId');
  const hasOtherOption = question.metadata?.hasOtherOption === true;
  if (selected && selected.id !== otherOptionId) {
    const radio = findControlForOption(radios, selected, options);
    if (!radio) return failure(question.id, `no radio input found for option "${selected.label}"`);
    if (!radio.checked) {
      clickControl(clickTargetFor(radio));
      const checked = await waitForCondition(() => radio.checked, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
      if (!checked) return failure(question.id, `option "${selected?.label}" did not become checked`);
    }
    return { questionId: question.id, success: true, verified: true };
  }

  // "Other" branch: either the other option was selected explicitly or no
  // option matched and the question offers a free-text alternative.
  if (selected && !texts.length) {
    return failure(question.id, 'selecting the other option requires a text value');
  }
  if (!selected && !hasOtherOption) {
    return failure(question.id, `no option matches "${texts[0]}"`);
  }
  const otherRadio = findOtherControl(radios, otherOptionId);
  if (!otherRadio) return failure(question.id, 'no "other" radio input found');
  if (!otherRadio.checked) {
    clickControl(clickTargetFor(otherRadio));
    const checked = await waitForCondition(() => otherRadio.checked, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
    if (!checked) return failure(question.id, 'the "other" radio did not become checked');
  }
  const otherText = texts[0] ?? '';
  if (otherText) {
    const textInput = findOtherTextInput(otherRadio);
    if (!textInput) return failure(question.id, 'found no text input for the "other" option');
    if (!setTextValue(textInput, otherText)) {
      return failure(question.id, 'could not set the "other" option text');
    }
    const verified = otherRadio.checked && textInput.value === otherText;
    return {
      questionId: question.id,
      success: verified,
      verified,
      ...(verified ? {} : { message: 'the "other" option text did not persist' }),
    };
  }
  return { questionId: question.id, success: true, verified: true };
}

/** Fill a multiple-choice (checkbox) question. */
async function fillMultipleChoice(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const options = question.options ?? [];
  const checkboxes = Array.from(item.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  if (checkboxes.length === 0) return failure(question.id, 'no checkbox inputs found for the choice question');

  const desired: FormOption[] = [];
  const unmatchedTexts: string[] = [];
  if (answer.optionIds?.length) {
    const { matched, missing } = matchOptionsById(options, answer.optionIds);
    if (missing.length > 0) return failure(question.id, `no option with id "${missing[0]}"`);
    desired.push(...matched);
  } else {
    const texts = answerTexts(answer);
    if (texts.length === 0) return failure(question.id, 'answer has no value');
    for (const text of texts) {
      const match = matchOptionByText(options, text);
      if (match) desired.push(match);
      else unmatchedTexts.push(text);
    }
  }

  const otherOptionId = readStringMetadata(question.metadata, 'otherOptionId');
  const hasOtherOption = question.metadata?.hasOtherOption === true;
  for (const option of desired) {
    if (option.id === otherOptionId) {
      if (unmatchedTexts.length > 0) {
        const otherResult = await applyOtherOption(question, checkboxes, otherOptionId, unmatchedTexts.shift() ?? '');
        if (!otherResult.success) return otherResult;
      }
      continue;
    }
    const box = findControlForOption(checkboxes, option, options);
    if (!box) return failure(question.id, `no checkbox input found for option "${option.label}"`);
    if (!box.checked) {
      clickControl(clickTargetFor(box));
      const checked = await waitForCondition(() => box.checked, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
      if (!checked) return failure(question.id, `option "${option.label}" did not become checked`);
    }
  }

  if (unmatchedTexts.length > 0) {
    if (!hasOtherOption) return failure(question.id, `no option matches "${unmatchedTexts[0]}"`);
    const otherResult = await applyOtherOption(question, checkboxes, otherOptionId, unmatchedTexts[0]);
    if (!otherResult.success) return otherResult;
  }
  return { questionId: question.id, success: true, verified: true };
}

/** Click an "other" checkbox and fill its embedded text input. */
async function applyOtherOption(
  question: NormalizedQuestion,
  checkboxes: HTMLInputElement[],
  otherOptionId: string | undefined,
  text: string,
): Promise<FillResult> {
  const otherBox = findOtherControl(checkboxes, otherOptionId);
  if (!otherBox) return failure(question.id, 'found no "other" checkbox input');
  if (!otherBox.checked) {
    clickControl(clickTargetFor(otherBox));
    const checked = await waitForCondition(() => otherBox.checked, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
    if (!checked) return failure(question.id, 'the "other" checkbox did not become checked');
  }
  const textInput = findOtherTextInput(otherBox);
  if (!textInput) return failure(question.id, 'found no text input for the "other" option');
  if (!setTextValue(textInput, text)) return failure(question.id, 'could not set the "other" option text');
  const verified = otherBox.checked && textInput.value === text;
  return {
    questionId: question.id,
    success: verified,
    verified,
    ...(verified ? {} : { message: 'the "other" option text did not persist' }),
  };
}

// ---------------------------------------------------------------------------
// Rating
// ---------------------------------------------------------------------------

/** Fill a rating question by clicking the Nth star/number control. */
async function fillRating(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const controls = findRatingControls(item);
  if (controls.length === 0) return failure(question.id, 'no rating controls found');

  const value = ratingValueFromAnswer(question, answer);
  if (value === null) return failure(question.id, 'answer does not contain a numeric rating');
  const minimum = question.constraints?.minimum ?? 1;
  const maximum = question.constraints?.maximum ?? controls.length;
  if (value < minimum || value > maximum) {
    return failure(question.id, `rating ${value} is outside the supported range ${minimum}-${maximum}`);
  }
  const index = Math.round(value) - minimum;
  const control = controls[index];
  if (!control) return failure(question.id, 'no rating control at the requested position');

  clickControl(control);
  const selected = await waitForCondition(() => isControlSelected(control), VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
  if (selected) return { questionId: question.id, success: true, verified: true };

  const exposesState = controls.some(
    (candidate) =>
      candidate.hasAttribute('aria-pressed') ||
      candidate.hasAttribute('aria-checked') ||
      /selected|active|checked/i.test(candidate.getAttribute('class') ?? ''),
  );
  if (exposesState) return failure(question.id, 'the rating selection state did not update after the click');
  return {
    questionId: question.id,
    success: true,
    verified: false,
    message: 'clicked the rating control; it exposes no observable selection state',
  };
}

/** Extract the numeric rating target from an answer (number, string or id). */
function ratingValueFromAnswer(question: NormalizedQuestion, answer: NormalizedAnswer): number | null {
  if (typeof answer.value === 'number' && Number.isFinite(answer.value)) return answer.value;
  if (typeof answer.value === 'string') {
    const parsed = Number(answer.value.trim());
    if (Number.isFinite(parsed)) return parsed;
  }
  if (answer.optionIds?.length) {
    const option = question.options?.find((candidate) => candidate.id === answer.optionIds?.[0]);
    if (option) {
      const parsed = Number(option.id);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return null;
}

// ---------------------------------------------------------------------------
// Likert
// ---------------------------------------------------------------------------

/** Fill a likert grid from "row:column" answer pairs. */
async function fillLikert(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const groups = groupRadiosByName(item);
  const options = question.options ?? [];
  if (groups.length === 0) return failure(question.id, 'no radio groups found for the likert question');
  const columns = readStringArrayMetadata(question.metadata, 'likertColumns');

  const entries = likertEntries(answer);
  if (entries.length === 0) return failure(question.id, 'answer has no "row:column" pairs');

  for (const entry of entries) {
    const separator = entry.indexOf(':');
    if (separator <= 0) return failure(question.id, `expected a "row:column" pair but received "${entry}"`);
    const rowText = entry.slice(0, separator).trim();
    const columnText = entry.slice(separator + 1).trim();

    const rowOption = matchOptionByText(options, rowText);
    const rowIndex = rowOption ? options.findIndex((option) => option.id === rowOption.id) : -1;
    const group = (rowIndex >= 0 ? groups[rowIndex] : undefined) ?? groups.find((g) => g.name === rowText);
    if (!group) return failure(question.id, `no likert row matches "${rowText}"`);

    const columnIndex = matchLikertColumn(columnText, columns);
    if (columnIndex < 0) return failure(question.id, `no likert column matches "${columnText}"`);
    const radio =
      group.inputs[columnIndex] ??
      group.inputs.find((candidate) => normalizeText(candidate.value) === normalizeText(columnText));
    if (!radio) return failure(question.id, `no cell radio for row "${rowText}" and column "${columnText}"`);

    if (!radio.checked) {
      clickControl(clickTargetFor(radio));
      const checked = await waitForCondition(() => radio.checked, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
      if (!checked) return failure(question.id, `the cell radio for "${entry}" did not become checked`);
    }
  }
  return { questionId: question.id, success: true, verified: true };
}

/** Answer entries for likert questions: string or string[] of "row:column". */
function likertEntries(answer: NormalizedAnswer): string[] {
  if (Array.isArray(answer.value)) return answer.value.map((entry) => String(entry).trim()).filter(Boolean);
  if (typeof answer.value === 'string' && answer.value.trim() !== '') return [answer.value.trim()];
  return [];
}

/** Resolve a likert column reference to a 0-based index, or -1. */
function matchLikertColumn(columnText: string, columns: string[]): number {
  if (/^\d+$/.test(columnText)) {
    const oneBased = Number(columnText);
    return oneBased >= 1 && oneBased <= columns.length ? oneBased - 1 : -1;
  }
  const normalized = normalizeText(columnText);
  const exact = columns.findIndex((column) => normalizeText(column) === normalized);
  if (exact >= 0) return exact;
  let bestIndex = -1;
  let bestScore = 0;
  columns.forEach((column, index) => {
    const score = similarity(column, columnText);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  });
  return bestScore >= LIKERT_MATCH_THRESHOLD ? bestIndex : -1;
}

// ---------------------------------------------------------------------------
// Dropdown
// ---------------------------------------------------------------------------

/** Fill a dropdown (select) question. */
async function fillDropdown(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const select = item.querySelector<HTMLSelectElement>('select');
  if (!select) return failure(question.id, 'no select element found for the dropdown question');
  const options = question.options ?? [];

  let target: FormOption | undefined;
  if (answer.optionIds?.length) {
    target = options.find((option) => option.id === answer.optionIds?.[0]);
    if (!target) return failure(question.id, `no option with id "${answer.optionIds[0]}"`);
  } else {
    const texts = answerTexts(answer);
    if (texts.length === 0) return failure(question.id, 'answer has no value');
    target = matchOptionByText(options, texts[0]);
    if (!target) return failure(question.id, `no option matches "${texts[0]}"`);
  }

  const optionElements = Array.from(select.options);
  const targetElement =
    optionElements.find((option) => option.value === target?.value || option.value === target?.id) ??
    optionElements.find((option) => normalizeText(option.textContent ?? '') === normalizeText(target?.label ?? ''));
  if (!targetElement) return failure(question.id, `the dropdown has no option "${target?.label}"`);

  const win = getRealmWindow(select);
  const setter = win ? Object.getOwnPropertyDescriptor(win.HTMLSelectElement.prototype, 'value')?.set : undefined;
  try {
    if (setter) setter.call(select, targetElement.value);
    else select.value = targetElement.value;
  } catch {
    select.value = targetElement.value;
  }
  if (win) {
    select.dispatchEvent(new win.Event('input', { bubbles: true }));
    select.dispatchEvent(new win.Event('change', { bubbles: true }));
  }
  const verified = await waitForCondition(() => select.value === targetElement.value, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
  return verified
    ? { questionId: question.id, success: true, verified: true }
    : { questionId: question.id, success: false, verified: false, message: 'the dropdown value did not persist' };
}

// ---------------------------------------------------------------------------
// Text-like questions
// ---------------------------------------------------------------------------

/** Fill a text-like question (short/long text, email, url, number, date, time). */
async function fillText(
  item: Element,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  if (answer.value === null || answer.value === undefined || answer.value === '') {
    return failure(question.id, 'answer has no value');
  }
  let expected = String(answer.value);
  if (question.type === 'date') {
    const normalized = normalizeDateValue(expected);
    if (!normalized) return failure(question.id, `"${expected}" is not a recognizable date`);
    expected = normalized;
  } else if (question.type === 'time') {
    const normalized = normalizeTimeValue(expected);
    if (!normalized) return failure(question.id, `"${expected}" is not a recognizable time`);
    expected = normalized;
  }
  const control = findTextControl(item, question.type);
  if (!control) return failure(question.id, `no ${question.type} input found`);
  if (!setTextValue(control, expected)) return failure(question.id, 'could not set the input value');

  const verified = await waitForCondition(() => control.value === expected, VERIFY_TIMEOUT_MS, VERIFY_POLL_MS);
  return verified
    ? { questionId: question.id, success: true, verified: true }
    : { questionId: question.id, success: false, verified: false, message: 'the input value did not persist' };
}

/** Locate the writable control of a text-like question. */
function findTextControl(
  item: Element,
  type: string,
): HTMLInputElement | HTMLTextAreaElement | null {
  const selectors: string[] =
    type === 'long_text'
      ? ['textarea', 'input[type="text"]']
      : type === 'date'
        ? ['input[type="date"]', '[data-automation-id="dateQuestion"] input']
        : type === 'time'
          ? ['input[type="time"]', '[data-automation-id="timeQuestion"] input']
          : [
              'input[type="text"]',
              'input[type="email"]',
              'input[type="url"]',
              'input[type="number"]',
              'input[type="tel"]',
              'input:not([type])',
              'textarea',
            ];
  for (const selector of selectors) {
    const found = item.querySelector(selector);
    if (found && (found.tagName === 'INPUT' || found.tagName === 'TEXTAREA')) {
      return found as HTMLInputElement | HTMLTextAreaElement;
    }
  }
  return null;
}

/** Normalize a date answer to the YYYY-MM-DD format date inputs expect. */
function normalizeDateValue(value: string): string | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const parsed = Date.parse(value);
  if (Number.isNaN(parsed)) return null;
  return new Date(parsed).toISOString().slice(0, 10);
}

/** Normalize a time answer to the HH:MM format time inputs expect. */
function normalizeTimeValue(value: string): string | null {
  const match = /^\s*(\d{1,2}):(\d{2})(?::(\d{2}))?\s*(am|pm)?\s*$/i.exec(value);
  if (!match) return null;
  let hours = Number(match[1]);
  const minutes = match[2];
  const meridiem = match[4]?.toLowerCase();
  if (meridiem === 'pm' && hours < 12) hours += 12;
  if (meridiem === 'am' && hours === 12) hours = 0;
  if (hours > 23) return null;
  return `${String(hours).padStart(2, '0')}:${minutes}`;
}

// ---------------------------------------------------------------------------
// Shared matching helpers
// ---------------------------------------------------------------------------

/** Build a failed FillResult with a message. */
function failure(questionId: string, message: string): FillResult {
  return { questionId, success: false, message };
}

/** The plain-text answer candidates of an answer (optionIds handled apart). */
function answerTexts(answer: NormalizedAnswer): string[] {
  if (Array.isArray(answer.value)) return answer.value.map((entry) => String(entry));
  if (answer.value === null || answer.value === undefined || answer.value === '') return [];
  return [String(answer.value)];
}

/** Match an option by id list; returns matched options and missing ids. */
function matchOptionsById(options: FormOption[], ids: string[]): { matched: FormOption[]; missing: string[] } {
  const matched: FormOption[] = [];
  const missing: string[] = [];
  for (const id of ids) {
    const option = options.find((candidate) => candidate.id === id);
    if (option) matched.push(option);
    else missing.push(id);
  }
  return { matched, missing };
}

/**
 * Match an option by answer text: exact normalized label/value first, then
 * the best similarity >= 0.75.
 */
function matchOptionByText(options: FormOption[], text: string): FormOption | undefined {
  const normalized = normalizeText(text);
  const exact = options.find(
    (option) =>
      normalizeText(option.label) === normalized ||
      (option.value !== undefined && normalizeText(option.value ?? '') === normalized),
  );
  if (exact) return exact;
  let best: FormOption | undefined;
  let bestScore = 0;
  for (const option of options) {
    const score = similarity(option.label, text);
    if (score > bestScore) {
      best = option;
      bestScore = score;
    }
  }
  return bestScore >= OPTION_MATCH_THRESHOLD ? best : undefined;
}

/** Find the radio/checkbox backing an option: by value, then index, then label. */
function findControlForOption(
  controls: HTMLInputElement[],
  option: FormOption,
  options: FormOption[],
): HTMLInputElement | null {
  const byValue = controls.find(
    (control) => control.value !== '' && (control.value === option.value || control.value === option.id),
  );
  if (byValue) return byValue;
  const optionIndex = options.findIndex((candidate) => candidate.id === option.id);
  if (optionIndex >= 0 && optionIndex < controls.length) return controls[optionIndex] ?? null;
  const normalized = normalizeText(option.label);
  return (
    controls.find(
      (control) => normalizeText(getAccessibleText(control.closest('label') ?? control)) === normalized,
    ) ?? null
  );
}

/** Find the "other" radio/checkbox: by its id, or the one owning a text input. */
function findOtherControl(
  controls: HTMLInputElement[],
  otherOptionId: string | undefined,
): HTMLInputElement | undefined {
  if (otherOptionId) {
    const byId = controls.find((control) => control.value === otherOptionId || control.id === otherOptionId);
    if (byId) return byId;
  }
  return controls.find((control) => {
    const label = control.closest('label');
    return !!label && !!label.querySelector('input[type="text"]');
  });
}

/** The free-text input embedded in an "other" choice's label. */
function findOtherTextInput(control: HTMLInputElement): HTMLInputElement | null {
  const label = control.closest('label');
  const scoped = label ?? control.parentElement ?? control;
  return scoped.querySelector<HTMLInputElement>('input[type="text"]');
}

/** Click the control itself when visible, otherwise its label wrapper. */
function clickTargetFor(control: Element): Element {
  if (isElementVisible(control)) return control;
  return control.closest('label') ?? control;
}
