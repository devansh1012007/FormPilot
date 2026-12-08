/**
 * Google Forms question extraction.
 *
 * Walks the visible div[role="listitem"] elements of the active section and
 * normalizes every question into the platform-independent form model. Google
 * Forms shows one section at a time, so the result contains exactly one
 * FormSection. Anything the parser cannot classify is still extracted with
 * type 'unknown' so the engine can report it instead of silently pretending.
 */
import type {
  AdapterCapabilities,
  BrowserContext,
  FormOption,
  NormalizedForm,
  NormalizedQuestion,
  QuestionConstraints,
  QuestionType,
} from '../../shared';
import { generateId } from '../../shared';
import { getActiveDocument, setBrowserContext } from './context-store';
import {
  findTextInput,
  getFormTitle,
  getGridRows,
  getSectionTitle,
  getVisibleListitems,
  readOptionLabel,
  readQuestionTitle,
  safeQuerySelector,
  safeQuerySelectorAll,
} from './dom-helpers';

/**
 * Capabilities of the Google Forms platform adapter: sections navigation,
 * back navigation, conditional (go-to-section) questions, file uploads,
 * submission, per-field validation, image choice options and dynamically
 * revealed questions are all supported by the platform.
 */
export const GOOGLE_FORMS_CAPABILITIES: AdapterCapabilities = {
  navigation: true,
  previousNavigation: true,
  conditionalQuestions: true,
  fileUpload: true,
  submission: true,
  validation: true,
  imageQuestions: true,
  dynamicQuestions: true,
};

/** Text-cue patterns used to infer the semantic type of a plain text input. */
const TEXT_TYPE_CUES: Array<{ type: QuestionType; pattern: RegExp }> = [
  { type: 'date', pattern: /\bdate\b/i },
  { type: 'time', pattern: /\btime\b/i },
  { type: 'email', pattern: /e-?mail/i },
  { type: 'phone', pattern: /\b(phone|mobile|telephone)\b/i },
  { type: 'number', pattern: /\b(number|amount|quantity|age)\b/i },
  { type: 'url', pattern: /\b(url|website|web site)\b/i },
];

/** Extract and normalize the currently visible section of a Google Form. */
export async function extractGoogleForm(context: BrowserContext): Promise<NormalizedForm> {
  setBrowserContext(context);
  const doc = getActiveDocument();

  const questions: NormalizedQuestion[] = [];
  if (doc) {
    const items = getVisibleListitems(doc);
    items.forEach((listitem, index) => {
      const question = parseListitem(listitem, index);
      if (question) questions.push(question);
    });
  }

  const section = {
    id: generateId('gf-section'),
    title: doc ? getSectionTitle(doc) : undefined,
    questions,
  };
  const formEl = doc ? safeQuerySelector<HTMLFormElement>(doc, 'form[action*="docs.google.com/forms"]') : null;
  const form: NormalizedForm = {
    id: formEl?.getAttribute('action') || context.url || generateId('gf-form'),
    platform: 'google-forms',
    url: context.url,
    title: doc ? getFormTitle(doc) : undefined,
    sections: [section],
    capabilities: GOOGLE_FORMS_CAPABILITIES,
  };
  return form;
}

/**
 * Normalize a single listitem into a question, or null when the listitem has
 * neither a heading nor any recognizable control (nothing to ask about).
 */
function parseListitem(listitem: HTMLElement, index: number): NormalizedQuestion | null {
  const itemId = listitem.getAttribute('data-item-id') ?? generateId('gf-question');
  const { title, required } = readQuestionTitle(listitem);
  const metadata: Record<string, unknown> = { listitemIndex: index };

  const fileInput = safeQuerySelector<HTMLInputElement>(listitem, 'input[type="file"]');
  if (fileInput) {
    return buildFileQuestion(itemId, title, required, fileInput, metadata);
  }

  const grid = findGridContainer(listitem);
  if (grid) {
    const gridQuestion = buildGridQuestion(itemId, title, required, grid, metadata);
    if (gridQuestion) return gridQuestion;
  }

  const scaleRange = detectLinearScale(listitem);
  if (scaleRange) {
    return buildLinearScaleQuestion(itemId, title, required, listitem, scaleRange, metadata);
  }

  if (safeQuerySelector(listitem, '[role="radio"]')) {
    return buildChoiceQuestion(itemId, title, required, listitem, 'single_choice', metadata);
  }
  if (safeQuerySelector(listitem, '[role="checkbox"]')) {
    return buildChoiceQuestion(itemId, title, required, listitem, 'multiple_choice', metadata);
  }

  if (safeQuerySelector(listitem, '[role="listbox"]') && safeQuerySelector(listitem, '[role="option"]')) {
    return buildDropdownQuestion(itemId, title, required, listitem, metadata);
  }

  const textField = findTextInput(listitem);
  if (textField) {
    return buildTextQuestion(itemId, title, required, textField, metadata);
  }

  if (title !== '') {
    return buildUnknownQuestion(itemId, title, required, metadata);
  }
  return null;
}

/**
 * Build the CSS selector that locates this question: the data-item-id root of
 * the listitem plus the inner control selector (each part of a comma
 * separated inner selector is prefixed with the root).
 */
function itemSelector(itemId: string, inner?: string): string {
  const root = `div[role="listitem"][data-item-id="${itemId}"]`;
  if (!inner) return root;
  return inner
    .split(',')
    .map((part) => `${root} ${part.trim()}`)
    .join(', ');
}

/** Collect the data-value attributes of a list of choice controls, in order. */
function collectDataValues(controls: HTMLElement[]): string[] {
  return controls
    .map((control) => control.getAttribute('data-value'))
    .filter((value): value is string => value !== null);
}

/** Group container of a choice question, used for its accessible name. */
function choiceGroupName(listitem: HTMLElement): string | undefined {
  const group = safeQuerySelector<HTMLElement>(listitem, '[role="radiogroup"], [role="group"], [role="listbox"]');
  const name = group?.getAttribute('aria-label');
  return name && name.trim() !== '' ? name.trim() : undefined;
}

// ---------------------------------------------------------------------------
// Choice questions (single choice, multiple choice)
// ---------------------------------------------------------------------------

/** Build a single_choice or multiple_choice question from its controls. */
function buildChoiceQuestion(
  itemId: string,
  title: string,
  required: boolean,
  listitem: HTMLElement,
  type: 'single_choice' | 'multiple_choice',
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  const role = type === 'single_choice' ? 'radio' : 'checkbox';
  const controls = safeQuerySelectorAll<HTMLElement>(listitem, `[role="${role}"]`);
  const options: FormOption[] = controls.map((control, i) => {
    const dataValue = control.getAttribute('data-value');
    return {
      id: dataValue ?? `option-${i}`,
      label: readOptionLabel(control),
      value: dataValue ?? undefined,
    };
  });

  const metadata: Record<string, unknown> = { ...baseMetadata };
  const dataValues = collectDataValues(controls);
  if (dataValues.length > 0) metadata.dataValues = dataValues;
  const otherControl = controls.find((control) => control.querySelector('input[type="text"]'));
  if (otherControl) {
    metadata.hasOtherOption = true;
    metadata.otherOptionId = otherControl.getAttribute('data-value') ?? `option-${controls.indexOf(otherControl)}`;
  }
  const imageUrls = controls
    .map((control) => control.querySelector('img')?.getAttribute('src') ?? '')
    .filter((src) => src !== '');
  if (imageUrls.length > 0) metadata.imageUrls = imageUrls;

  return {
    id: itemId,
    title,
    type,
    required,
    options,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, `[role="${role}"]`),
      role,
      name: choiceGroupName(listitem) ?? (title !== '' ? title : undefined),
      metadata,
    },
  };
}

// ---------------------------------------------------------------------------
// Linear scale
// ---------------------------------------------------------------------------

/**
 * Detect a linear scale listitem: a radiogroup carrying aria-valuemin and
 * aria-valuemax (directly, on a child or on a slider), or a radiogroup whose
 * radio values form a run of consecutive numbers.
 */
function detectLinearScale(listitem: HTMLElement): { minimum: number; maximum: number } | null {
  const group = safeQuerySelector<HTMLElement>(listitem, '[role="radiogroup"]');
  if (!group) return null;
  const radios = safeQuerySelectorAll<HTMLElement>(group, '[role="radio"]');
  if (radios.length === 0) return null;

  if (safeQuerySelector(group, '[role="slider"]')) {
    const minimum = readNumberAttr(group, 'aria-valuemin') ?? readNumberAttrOnAll(radios, 'aria-valuemin') ?? 1;
    const maximum = readNumberAttr(group, 'aria-valuemax') ?? readNumberAttrOnAll(radios, 'aria-valuemax') ?? radios.length;
    return { minimum, maximum };
  }

  const minAttr = readNumberAttr(group, 'aria-valuemin') ?? readNumberAttrOnAll(radios, 'aria-valuemin');
  const maxAttr = readNumberAttr(group, 'aria-valuemax') ?? readNumberAttrOnAll(radios, 'aria-valuemax');
  if (minAttr !== null && maxAttr !== null) return { minimum: minAttr, maximum: maxAttr };

  if (radios.length >= 2) {
    const values = radios.map((radio) => radio.getAttribute('data-value') ?? radio.getAttribute('aria-label'));
    if (values.every((value): value is string => value !== null && /^\d+$/.test(value.trim()))) {
      const numbers = values.map((value) => Number(value.trim()));
      const consecutive = numbers.every((n, i) => i === 0 || n === numbers[i - 1] + 1);
      if (consecutive) return { minimum: numbers[0], maximum: numbers[numbers.length - 1] };
    }
  }
  return null;
}

/** Parse an integer attribute of an element, or null when absent or not numeric. */
function readNumberAttr(el: Element, name: string): number | null {
  const raw = el.getAttribute(name);
  if (raw === null || raw.trim() === '' || !/^-?\d+$/.test(raw.trim())) return null;
  return Number(raw.trim());
}

/** The first numeric value of an attribute found on any of the elements. */
function readNumberAttrOnAll(elements: Element[], name: string): number | null {
  for (const el of elements) {
    const value = readNumberAttr(el, name);
    if (value !== null) return value;
  }
  return null;
}

/** Build a linear_scale question with minimum/maximum constraints. */
function buildLinearScaleQuestion(
  itemId: string,
  title: string,
  required: boolean,
  listitem: HTMLElement,
  range: { minimum: number; maximum: number },
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  const group = safeQuerySelector<HTMLElement>(listitem, '[role="radiogroup"]');
  const radios = safeQuerySelectorAll<HTMLElement>(group ?? listitem, '[role="radio"]');
  const options: FormOption[] = radios.map((radio, i) => {
    const dataValue = radio.getAttribute('data-value');
    return { id: dataValue ?? `option-${i}`, label: readOptionLabel(radio), value: dataValue ?? undefined };
  });
  const dataValues = collectDataValues(radios);
  const metadata: Record<string, unknown> = { ...baseMetadata };
  if (dataValues.length > 0) metadata.dataValues = dataValues;

  const constraints: QuestionConstraints = { minimum: range.minimum, maximum: range.maximum };
  return {
    id: itemId,
    title,
    type: 'linear_scale',
    required,
    options,
    constraints,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, '[role="radiogroup"] [role="radio"]'),
      role: 'radio',
      name: group?.getAttribute('aria-label')?.trim() ?? (title !== '' ? title : undefined),
      metadata,
    },
  };
}

// ---------------------------------------------------------------------------
// Grid questions
// ---------------------------------------------------------------------------

/**
 * Find the grid container of a listitem: an element with role="grid", or a
 * table whose cells contain radio or checkbox controls.
 */
function findGridContainer(listitem: HTMLElement): HTMLElement | null {
  const container = safeQuerySelector<HTMLElement>(listitem, '[role="grid"], table');
  if (!container) return null;
  const hasChoiceCells = !!container.querySelector('[role="radio"], [role="checkbox"]');
  return hasChoiceCells ? container : null;
}

/** Build a single_choice_grid or multiple_choice_grid question. */
function buildGridQuestion(
  itemId: string,
  title: string,
  required: boolean,
  grid: HTMLElement,
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion | null {
  const rows = getGridRows(grid).filter((row) => row.querySelector('[role="radio"], [role="checkbox"]'));
  if (rows.length === 0) return null;

  const cellRole = rows[0].querySelector('[role="radio"]') ? 'radio' : 'checkbox';
  const type: QuestionType = cellRole === 'radio' ? 'single_choice_grid' : 'multiple_choice_grid';

  const firstRowCells = safeQuerySelectorAll<HTMLElement>(rows[0], `[role="${cellRole}"]`);
  const columnLabels = firstRowCells.map((cell) => readOptionLabel(cell));
  const columnValues = firstRowCells.map((cell) => cell.getAttribute('data-value'));

  const options: FormOption[] = rows.map((row, i) => {
    const header = safeQuerySelector<HTMLElement>(row, '[role="rowheader"], th');
    const rowLabel =
      (header?.textContent ?? '').replace(/\s+/g, ' ').trim() ||
      (row.getAttribute('aria-label') ?? '').trim() ||
      `Row ${i + 1}`;
    const dataValue = row.getAttribute('data-value');
    return { id: dataValue ?? `row-${i}`, label: rowLabel, value: dataValue ?? undefined };
  });

  const metadata: Record<string, unknown> = {
    ...baseMetadata,
    gridType: cellRole === 'radio' ? 'single' : 'multiple',
    gridColumnLabels: columnLabels,
  };
  if (columnValues.length > 0 && columnValues.every((value) => value !== null)) {
    metadata.gridColumnValues = columnValues;
  }

  return {
    id: itemId,
    title,
    type,
    required,
    options,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, '[role="grid"], table'),
      role: 'grid',
      name: grid.getAttribute('aria-label')?.trim() ?? (title !== '' ? title : undefined),
      metadata,
    },
  };
}

// ---------------------------------------------------------------------------
// Dropdown questions
// ---------------------------------------------------------------------------

/** Build a dropdown question from a listbox and its options. */
function buildDropdownQuestion(
  itemId: string,
  title: string,
  required: boolean,
  listitem: HTMLElement,
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  const optionEls = safeQuerySelectorAll<HTMLElement>(listitem, '[role="option"]');
  const options: FormOption[] = optionEls.map((optionEl, i) => {
    const dataValue = optionEl.getAttribute('data-value');
    return { id: dataValue ?? `option-${i}`, label: readOptionLabel(optionEl), value: dataValue ?? undefined };
  });
  const dataValues = collectDataValues(optionEls);
  const metadata: Record<string, unknown> = { ...baseMetadata };
  if (dataValues.length > 0) metadata.dataValues = dataValues;

  return {
    id: itemId,
    title,
    type: 'dropdown',
    required,
    options,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, '[role="option"]'),
      role: 'listbox',
      name: choiceGroupName(listitem) ?? (title !== '' ? title : undefined),
      metadata,
    },
  };
}

// ---------------------------------------------------------------------------
// Text questions
// ---------------------------------------------------------------------------

/** Build a text question (short/long/email/phone/number/date/time/url) from its field. */
function buildTextQuestion(
  itemId: string,
  title: string,
  required: boolean,
  field: HTMLInputElement | HTMLTextAreaElement,
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  const typeAttr = (field.getAttribute('type') ?? 'text').toLowerCase();
  let type: QuestionType;
  if (field.tagName === 'TEXTAREA') {
    type = 'long_text';
  } else if (typeAttr === 'email') {
    type = 'email';
  } else if (typeAttr === 'tel') {
    type = 'phone';
  } else if (typeAttr === 'number') {
    type = 'number';
  } else if (typeAttr === 'url') {
    type = 'url';
  } else if (typeAttr === 'date') {
    type = 'date';
  } else if (typeAttr === 'time') {
    type = 'time';
  } else {
    type = inferTextTypeFromCues(field);
  }

  const constraints: QuestionConstraints = {};
  const maxLength = field.getAttribute('maxlength');
  if (maxLength !== null && /^\d+$/.test(maxLength)) constraints.maxLength = Number(maxLength);
  const minimum = readNumberAttr(field, 'aria-valuemin');
  if (minimum !== null) constraints.minimum = minimum;
  const maximum = readNumberAttr(field, 'aria-valuemax');
  if (maximum !== null) constraints.maximum = maximum;

  const tagSelector = field.tagName === 'TEXTAREA' ? 'textarea' : `input[type="${typeAttr}"]`;
  const hasConstraints = Object.keys(constraints).length > 0;

  return {
    id: itemId,
    title,
    type,
    required,
    ...(hasConstraints ? { constraints } : {}),
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, tagSelector),
      role: 'textbox',
      name: field.getAttribute('aria-label')?.trim() ?? (title !== '' ? title : undefined),
      metadata: { ...baseMetadata },
    },
  };
}

/** Infer the semantic type of a plain text input from its label cues. */
function inferTextTypeFromCues(field: HTMLInputElement | HTMLTextAreaElement): QuestionType {
  const cue = [field.getAttribute('aria-label'), field.getAttribute('title'), field.getAttribute('placeholder')]
    .filter((value): value is string => value !== null && value.trim() !== '')
    .join(' ');
  for (const cueEntry of TEXT_TYPE_CUES) {
    if (cueEntry.pattern.test(cue)) return cueEntry.type;
  }
  return 'short_text';
}

// ---------------------------------------------------------------------------
// File upload and unknown questions
// ---------------------------------------------------------------------------

/** Build a file_upload question. */
function buildFileQuestion(
  itemId: string,
  title: string,
  required: boolean,
  fileInput: HTMLInputElement,
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  const accept = (fileInput.getAttribute('accept') ?? '')
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  return {
    id: itemId,
    title,
    type: 'file_upload',
    required,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId, 'input[type="file"]'),
      role: 'button',
      name: fileInput.getAttribute('aria-label')?.trim() ?? (title !== '' ? title : undefined),
      metadata: { ...baseMetadata, ...(accept.length > 0 ? { accept } : {}) },
    },
  };
}

/** Build an 'unknown' question so the engine can report it as unsupported. */
function buildUnknownQuestion(
  itemId: string,
  title: string,
  required: boolean,
  baseMetadata: Record<string, unknown>,
): NormalizedQuestion {
  return {
    id: itemId,
    title,
    type: 'unknown',
    required,
    locator: {
      strategy: 'css',
      selector: itemSelector(itemId),
      metadata: { ...baseMetadata },
    },
  };
}
