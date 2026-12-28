/**
 * Generic web form field filling: resolves controls through their CSS
 * locators, matches answers to options (exact text, then similarity) and
 * interacts through trusted events, ARIA clicks or select values.
 */
import type { FillResult, FormOption, NormalizedAnswer, NormalizedQuestion } from '../../shared/types';
import { normalizeText, similarity } from '../../shared/utils';
import { getAccessibleName, isVisible } from '../../content/accessibility-scanner';
import { setAriaState, setValueTrusted } from '../../content/interaction-engine';
import { waitForCondition } from '../../content/mutation-observer';
import { findControlsBySelector } from './generic-parser';

/** Question types the generic engine cannot fill and reports as unsupported. */
const UNSUPPORTED_FILL_TYPES = new Set([
  'linear_scale',
  'rating',
  'ranking',
  'likert',
  'single_choice_grid',
  'multiple_choice_grid',
  'unknown',
]);

/** Minimal similarity (0..1) between an answer and an option label. */
const MATCH_THRESHOLD = 0.7;

/** Answer texts that mean "leave a lone checkbox unchecked". */
const FALSY_ANSWERS = new Set(['', 'no', 'false', '0', 'off', 'none', 'unchecked']);

/**
 * Fill one normalized question of a generic web form.
 *
 * @param question - The question to fill.
 * @param answer - The normalized answer.
 * @returns The fill result with verification outcome.
 */
export async function fillGenericField(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
): Promise<FillResult> {
  const fail = (message: string): FillResult => ({ questionId: question.id, success: false, message });

  if (question.locator.strategy !== 'css' || !question.locator.selector) {
    return fail('unsupported locator strategy');
  }
  const matches = findControlsBySelector(question.locator.selector);
  if (matches.length === 0) return fail('element not found');

  const index = Math.min(question.locator.index ?? 0, matches.length - 1);
  const primary = matches[index];

  if (question.type === 'file_upload') {
    return fillFileInput(question, answer, primary, fail);
  }
  if (UNSUPPORTED_FILL_TYPES.has(question.type)) {
    return fail('unsupported control');
  }

  if (primary instanceof HTMLSelectElement) {
    return fillSelect(primary, question, answer, fail);
  }
  if (question.type === 'single_choice' || question.type === 'multiple_choice') {
    return fillChoiceControls(question, answer, matches, fail);
  }
  if (question.type === 'dropdown') {
    return fillDropdown(question, answer, matches, primary, fail);
  }
  return fillTextControl(question, answer, primary, fail);
}

/**
 * Assign a user-selected resume to a native file input. The payload is passed
 * only for this field operation and is never persisted in answer history.
 */
function fillFileInput(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  primary: HTMLElement,
  fail: (message: string) => FillResult,
): FillResult {
  if (!(primary instanceof HTMLInputElement) || primary.type !== 'file') {
    return fail('resume upload requires a native file input');
  }
  const payload = answer.fileData;
  if (!payload?.dataUrl || !payload.fileName) return fail('no resume file is available for this upload field');
  try {
    const match = /^data:([^;,]*);base64,([\\s\\S]*)$/.exec(payload.dataUrl);
    if (!match) return fail('resume file payload is not a valid base64 data URL');
    const binary = atob(match[2]);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    const file = new File([bytes], payload.fileName, { type: payload.mimeType || match[1] || 'application/pdf' });
    const transfer = new DataTransfer();
    transfer.items.add(file);
    primary.files = transfer.files;
    primary.dispatchEvent(new Event('input', { bubbles: true }));
    primary.dispatchEvent(new Event('change', { bubbles: true }));
    const verified = primary.files?.length === 1 && primary.files[0].name === payload.fileName;
    return {
      questionId: question.id,
      success: verified,
      verified,
      message: verified ? 'resume file attached' : 'browser did not retain the selected resume file',
    };
  } catch {
    return fail('browser could not attach the selected resume file');
  }
}

/**
 * Fill a `<select>` element by matching the answer against its options.
 *
 * @param select - The select element.
 * @param question - The question being filled.
 * @param answer - The normalized answer.
 * @param fail - Failure helper.
 * @returns The fill result.
 */
async function fillSelect(
  select: HTMLSelectElement,
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  fail: (message: string) => FillResult,
): Promise<FillResult> {
  const optionEls = Array.from(select.options);
  const targets: HTMLOptionElement[] = [];
  const values = answerValueList(answer.value);

  for (const optionId of answer.optionIds ?? []) {
    const index = (question.options ?? []).findIndex((option) => option.id === optionId);
    let target = index >= 0 && index < optionEls.length ? optionEls[index] : undefined;
    if (!target) {
      target = optionEls.find(
        (option) =>
          option.value === optionId ||
          option.id === optionId ||
          normalizeText(option.text) === normalizeText(optionId),
      );
    }
    if (target && !targets.includes(target)) targets.push(target);
  }
  for (const value of values) {
    const target = bestOptionMatch(optionEls, value, question.options ?? []);
    if (target && !targets.includes(target)) targets.push(target);
  }
  if (targets.length === 0) return fail('no matching option');

  if (select.multiple) {
    for (const option of optionEls) option.selected = targets.includes(option);
  } else {
    select.value = targets[0].value;
  }
  select.dispatchEvent(new Event('input', { bubbles: true }));
  select.dispatchEvent(new Event('change', { bubbles: true }));

  const verified = select.multiple
    ? optionEls.every((option) => option.selected === targets.includes(option))
    : select.value === targets[0].value;
  return {
    questionId: question.id,
    success: verified,
    verified,
    message: verified ? undefined : 'selection not verified',
  };
}

/**
 * Fill a dropdown question: select elements are handled before dispatch;
 * inputs get typed into; ARIA listboxes pick among their option elements;
 * ARIA combobox widgets are opened first.
 */
async function fillDropdown(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  matches: HTMLElement[],
  primary: HTMLElement,
  fail: (message: string) => FillResult,
): Promise<FillResult> {
  if (primary instanceof HTMLInputElement) {
    const value = answerValueText(answer.value);
    const ok = await setValueTrusted(primary, value);
    return {
      questionId: question.id,
      success: ok,
      verified: ok,
      message: ok ? undefined : 'value not registered by the control',
    };
  }

  // The locator addresses selectable option elements (listbox question).
  const optionControls =
    primary.getAttribute('role') === 'option' || primary.closest('[role="option"], [role="listbox"]')
      ? matches
      : await openComboboxOptions(primary);
  if (optionControls.length === 0) return fail('combobox options not found');
  return fillChoiceControls(question, answer, optionControls, fail);
}

/**
 * Fill radio / checkbox / ARIA option controls by clicking each matching
 * control and verifying its selected state.
 */
async function fillChoiceControls(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  matches: HTMLElement[],
  fail: (message: string) => FillResult,
): Promise<FillResult> {
  const targets = resolveChoiceTargets(question, answer, matches);
  if (targets.length === 0) return fail('no matching option');

  for (const target of targets) {
    const selected = await setAriaState(target);
    if (!selected) {
      return { questionId: question.id, success: false, verified: false, message: 'selection did not stick' };
    }
  }
  return { questionId: question.id, success: true, verified: true };
}

/**
 * Fill a text-like question (short_text, long_text, email, phone, number,
 * date, time, url, address).
 */
async function fillTextControl(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  primary: HTMLElement,
  fail: (message: string) => FillResult,
): Promise<FillResult> {
  const value = answerValueText(answer.value);
  if (primary instanceof HTMLInputElement || primary instanceof HTMLTextAreaElement) {
    const ok = await setValueTrusted(primary, value);
    return {
      questionId: question.id,
      success: ok,
      verified: ok,
      message: ok ? undefined : 'value not registered by the control',
    };
  }
  if (isEditableElement(primary)) {
    primary.textContent = value;
    primary.dispatchEvent(new Event('input', { bubbles: true }));
    primary.dispatchEvent(new Event('change', { bubbles: true }));
    const ok = normalizeText(primary.textContent ?? '') === normalizeText(value);
    return {
      questionId: question.id,
      success: ok,
      verified: ok,
      message: ok ? undefined : 'value not registered by the control',
    };
  }
  return fail('unsupported control');
}

/**
 * Determine which controls an answer selects: answer option ids (mapped by
 * position when the option list aligns with the controls), answer texts
 * matched against labels / values, and lone checkables for any
 * affirmative answer.
 *
 * @param question - The question being filled.
 * @param answer - The normalized answer.
 * @param matches - Controls matched by the question's locator.
 * @returns The controls to activate.
 */
function resolveChoiceTargets(
  question: NormalizedQuestion,
  answer: NormalizedAnswer,
  matches: HTMLElement[],
): HTMLElement[] {
  const targets: HTMLElement[] = [];
  const values = answerValueList(answer.value);
  const options = question.options ?? [];
  // Positional mapping is only safe when the option list aligns with the
  // matched control set.
  const positional = options.length === matches.length;

  for (const optionId of answer.optionIds ?? []) {
    let target: HTMLElement | undefined;
    const index = options.findIndex((option) => option.id === optionId);
    if (positional && index >= 0 && index < matches.length) target = matches[index];
    if (!target) {
      target = matches.find(
        (control) => control.id === optionId || control.getAttribute('value') === optionId,
      );
    }
    if (target && !targets.includes(target)) targets.push(target);
  }

  for (const value of values) {
    const target = bestControlMatch(matches, value, options);
    if (target && !targets.includes(target)) targets.push(target);
  }

  // Lone checkable (e.g. a single "I agree" checkbox): any affirmative
  // answer selects it.
  if (targets.length === 0 && matches.length === 1 && options.length <= 1 && values.length > 0) {
    if (!FALSY_ANSWERS.has(normalizeText(values[0]))) targets.push(matches[0]);
  }

  return targets;
}

/**
 * Find the control best matching an answer text: exact normalized match
 * first, then the most similar label (>= 0.7).
 *
 * @param matches - Candidate controls.
 * @param value - Answer text.
 * @param options - Question options (index-aligned when counts match).
 * @returns The best matching control, or undefined.
 */
function bestControlMatch(
  matches: HTMLElement[],
  value: string,
  options: FormOption[],
): HTMLElement | undefined {
  const target = normalizeText(value);
  if (!target) return undefined;

  const labelsOf = (control: HTMLElement, index: number): string[] =>
    [getAccessibleName(control), control.getAttribute('value') ?? '', options[index]?.label ?? '']
      .map((label) => normalizeText(label))
      .filter((label) => label.length > 0);

  for (let i = 0; i < matches.length; i++) {
    if (labelsOf(matches[i], i).includes(target)) return matches[i];
  }

  let best: { control: HTMLElement; score: number } | undefined;
  for (let i = 0; i < matches.length; i++) {
    for (const label of labelsOf(matches[i], i)) {
      const score = similarity(label, value);
      if (score >= MATCH_THRESHOLD && (!best || score > best.score)) {
        best = { control: matches[i], score };
      }
    }
  }
  return best?.control;
}

/**
 * Find the select option best matching an answer text (exact normalized
 * match first, then similarity).
 *
 * @param optionEls - Option elements of the select.
 * @param value - Answer text.
 * @param options - Question options (index-aligned with the elements).
 * @returns The best matching option element, or undefined.
 */
function bestOptionMatch(
  optionEls: HTMLOptionElement[],
  value: string,
  options: FormOption[],
): HTMLOptionElement | undefined {
  const target = normalizeText(value);
  if (!target) return undefined;
  const labelsOf = (option: HTMLOptionElement, index: number): string[] =>
    [option.text, option.value, options[index]?.label ?? '']
      .map((label) => normalizeText(label))
      .filter((label) => label.length > 0);

  for (let i = 0; i < optionEls.length; i++) {
    if (labelsOf(optionEls[i], i).includes(target)) return optionEls[i];
  }

  let best: { option: HTMLOptionElement; score: number } | undefined;
  for (let i = 0; i < optionEls.length; i++) {
    for (const label of labelsOf(optionEls[i], i)) {
      const score = similarity(label, value);
      if (score >= MATCH_THRESHOLD && (!best || score > best.score)) {
        best = { option: optionEls[i], score };
      }
    }
  }
  return best?.option;
}

/**
 * Open an ARIA combobox widget and return its visible option elements.
 *
 * @param combobox - The combobox element.
 * @returns The option elements (empty when none appear).
 */
async function openComboboxOptions(combobox: HTMLElement): Promise<HTMLElement[]> {
  const collect = (): HTMLElement[] => {
    const controlledIds = (combobox.getAttribute('aria-controls') || combobox.getAttribute('aria-owns') || '')
      .split(/\s+/)
      .filter(Boolean);
    const lists = controlledIds
      .map((id) => combobox.ownerDocument?.getElementById(id))
      .filter((el): el is HTMLElement => el != null);
    for (const list of lists) {
      const options = Array.from(list.querySelectorAll<HTMLElement>('option, [role="option"]')).filter(isVisible);
      if (options.length > 0) return options;
    }
    return [];
  };

  combobox.click();
  await waitForCondition(() => collect().length > 0, 800, 25);
  return collect();
}

/**
 * Whether an element accepts free text through its content (contenteditable
 * or role=textbox).
 *
 * @param el - Candidate element.
 * @returns True for editable elements.
 */
function isEditableElement(el: HTMLElement): boolean {
  return (
    (typeof el.isContentEditable === 'boolean' && el.isContentEditable) ||
    el.hasAttribute('contenteditable') ||
    el.getAttribute('role') === 'textbox'
  );
}

/**
 * Flatten a normalized answer value into a list of answer texts.
 *
 * @param value - The answer value.
 * @returns Answer texts (empty for null).
 */
function answerValueList(value: NormalizedAnswer['value']): string[] {
  if (value == null) return [];
  if (Array.isArray(value)) return value.map((item) => String(item));
  return [String(value)];
}

/**
 * Render a normalized answer value as the text to type into a control.
 *
 * @param value - The answer value.
 * @returns The text value ('' for null).
 */
function answerValueText(value: NormalizedAnswer['value']): string {
  if (value == null) return '';
  if (Array.isArray(value)) return value.map((item) => String(item)).join(', ');
  return String(value);
}
