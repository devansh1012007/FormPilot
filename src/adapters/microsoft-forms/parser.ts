/**
 * Question extraction for Microsoft Forms.
 *
 * Walks the visible `[data-automation-id="questionItem"]` containers of the
 * currently rendered page and normalizes them into the universal form model.
 * MS Forms is a React app: every operation must re-query the DOM, so each
 * question carries locator metadata (ids, anchors, titles, index) instead of
 * element references.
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
import { setBrowserContext } from './context';
import {
  findRatingControls,
  getAccessibleText,
  groupRadiosByName,
  isElementVisible,
  isQuestionItemRequired,
} from './dom-helpers';
import type { QuestionLocatorMetadata, RadioGroup } from './dom-helpers';

/** Capabilities of the Microsoft Forms platform adapter. */
export const MS_FORMS_CAPABILITIES: AdapterCapabilities = {
  navigation: true,
  previousNavigation: true,
  conditionalQuestions: true,
  fileUpload: true,
  submission: true,
  validation: true,
  imageQuestions: false,
  dynamicQuestions: true,
};

/**
 * Extract and normalize the questions of the currently visible MS Forms page.
 * MS Forms renders one section per page, so the result contains a single
 * section; multi-page forms are walked via the navigator.
 */
export async function extractMicrosoftForm(context: BrowserContext): Promise<NormalizedForm> {
  setBrowserContext(context);
  const doc = context.getDocument();
  const items = doc
    ? Array.from(doc.querySelectorAll('[data-automation-id="questionItem"]')).filter(isElementVisible)
    : [];
  const questions = items.map((item, index) => parseQuestionItem(item, index));

  return {
    id: extractFormIdFromUrl(context.url),
    platform: 'microsoft-forms',
    url: context.url,
    title: readFormTitle(doc),
    sections: [
      {
        id: 'ms-section-1',
        ...(readSectionTitle(doc) ? { title: readSectionTitle(doc) } : {}),
        questions,
      },
    ],
    capabilities: { ...MS_FORMS_CAPABILITIES },
  };
}

// ---------------------------------------------------------------------------
// Question item parsing
// ---------------------------------------------------------------------------

/** Parse one questionItem container into a NormalizedQuestion. */
function parseQuestionItem(item: Element, index: number): NormalizedQuestion {
  const titleEl = item.querySelector('[data-automation-id="questionTitle"]');
  const rawTitle = getAccessibleText(titleEl);
  const title = stripRequiredMarker(rawTitle) || `Question ${index + 1}`;
  const required = isQuestionItemRequired(item);
  const id = deriveQuestionId(item, index, titleEl);
  const details = parseQuestionDetails(item);

  const labelledby = firstToken(item.getAttribute('aria-labelledby'));
  const groupName = details.groupName;
  const metadata: QuestionLocatorMetadata & Record<string, unknown> = {
    questionIndex: index,
    questionId: id,
    titleText: title,
    ...(labelledby ? { ariaLabelledby: labelledby } : {}),
    ...(groupName ? { groupName } : {}),
    ...(details.metadata ?? {}),
  };

  return {
    id,
    title,
    type: details.type,
    required,
    ...(details.options ? { options: details.options } : {}),
    ...(details.constraints ? { constraints: details.constraints } : {}),
    ...(Object.keys(metadata).length > 0 ? { metadata: { ...metadata } } : {}),
    locator: {
      strategy: 'css',
      selector: buildQuestionItemSelector(item),
      index,
      name: title,
      role: 'group',
      metadata: { ...metadata },
    },
  };
}

/** Inferred type plus the type-specific payload of one question item. */
type QuestionDetails = {
  type: QuestionType;
  options?: FormOption[];
  constraints?: QuestionConstraints;
  metadata?: Record<string, unknown>;
  groupName?: string;
};

/** Infer the question type of a question item and collect its payload. */
function parseQuestionDetails(item: Element): QuestionDetails {
  // File upload.
  if (item.querySelector('input[type="file"]')) return { type: 'file_upload' };

  // Rating / NPS (custom role=button controls, no native inputs).
  const ratingControls = findRatingControls(item);
  if (ratingControls.length > 0) return parseRatingDetails(ratingControls);

  // Likert grid: several radio groups of equal size (one per row).
  const radioGroups = groupRadiosByName(item);
  const groupSizes = new Set(radioGroups.map((group) => group.inputs.length));
  if (radioGroups.length >= 2 && groupSizes.size === 1 && (radioGroups[0]?.inputs.length ?? 0) >= 2) {
    return parseLikertDetails(item, radioGroups);
  }

  // Checkbox group -> multiple choice.
  const checkboxes = Array.from(item.querySelectorAll<HTMLInputElement>('input[type="checkbox"]'));
  if (checkboxes.length > 0) return parseCheckboxDetails(checkboxes);

  // Single radio group -> single choice.
  if (radioGroups.length === 1) return parseRadioDetails(radioGroups[0]);

  // Date / time questions.
  if (item.querySelector('input[type="date"], [data-automation-id="dateQuestion"]')) return { type: 'date' };
  if (item.querySelector('input[type="time"], [data-automation-id="timeQuestion"]')) return { type: 'time' };

  // Ranking: a list of draggable items with labels.
  const ranking = parseRankingDetails(item);
  if (ranking) return ranking;

  // Dropdown.
  const select = item.querySelector<HTMLSelectElement>('select');
  if (select) return parseDropdownDetails(select);

  // Long text.
  if (item.querySelector('textarea')) return { type: 'long_text' };

  // Typed text inputs.
  const textInput = item.querySelector<HTMLInputElement>('input[type="text"], input:not([type])');
  if (textInput) return { type: textInputType(textInput) };
  const typedInput = item.querySelector<HTMLInputElement>(
    'input[type="email"], input[type="url"], input[type="number"], input[type="tel"]',
  );
  if (typedInput) return { type: textInputType(typedInput) };

  return { type: 'unknown' };
}

/** Rating question: constraints come from the control count / aria numbers. */
function parseRatingDetails(controls: Element[]): QuestionDetails {
  const numbers = controls
    .map((control) => parseIntegerText(getAccessibleText(control)))
    .filter((value): value is number => value !== null);
  const minimum = numbers.length > 0 ? Math.min(...numbers) : 1;
  const maximum = numbers.length > 0 ? Math.max(...numbers) : controls.length;
  return {
    type: 'rating',
    constraints: { minimum, maximum },
    metadata: { ratingControlCount: controls.length, ratingMinimum: minimum, ratingMaximum: maximum },
  };
}

/** Likert grid: rows become options, column labels go to metadata. */
function parseLikertDetails(item: Element, groups: RadioGroup[]): QuestionDetails {
  const options: FormOption[] = groups.map((group, i) => ({
    id: `likert-row-${i + 1}`,
    label: readLikertRowLabel(group, i),
    value: group.name,
  }));
  return {
    type: 'likert',
    options,
    metadata: { likertColumns: readLikertColumns(item, groups) },
  };
}

/** Checkbox group; a checkbox whose label embeds a text input is "Other". */
function parseCheckboxDetails(checkboxes: HTMLInputElement[]): QuestionDetails {
  const options: FormOption[] = [];
  const metadata: Record<string, unknown> = {};
  checkboxes.forEach((box, i) => {
    if (hasOtherTextInput(box)) {
      metadata.hasOtherOption = true;
      metadata.otherOptionId = box.value || `option-${i + 1}`;
    }
    options.push(buildChoiceOption(box, i));
  });
  return {
    type: 'multiple_choice',
    options,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    groupName: checkboxes[0]?.name,
  };
}

/** Single radio group; a radio whose label embeds a text input is "Other". */
function parseRadioDetails(group: RadioGroup): QuestionDetails {
  const options: FormOption[] = [];
  const metadata: Record<string, unknown> = {};
  group.inputs.forEach((radio, i) => {
    if (hasOtherTextInput(radio)) {
      metadata.hasOtherOption = true;
      metadata.otherOptionId = radio.value || `option-${i + 1}`;
    }
    options.push(buildChoiceOption(radio, i));
  });
  return {
    type: 'single_choice',
    options,
    ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
    groupName: group.name,
  };
}

/** Ranking question: the draggable list items are the options. */
function parseRankingDetails(item: Element): QuestionDetails | null {
  const host = item.querySelector('[data-automation-id="rankingQuestion"]');
  const scope = host ?? item;
  const listItems = Array.from(scope.querySelectorAll('li'));
  if (listItems.length < 2) return null;
  const ranked = listItems.filter((li) => (li.getAttribute('aria-label') ?? '').trim() !== '' || getAccessibleText(li) !== '');
  if (ranked.length < 2) return null;
  // Without the dedicated container, refuse to classify ordinary content lists.
  if (!host && scope.querySelector('input, textarea, select, [role="button"]')) return null;
  const options: FormOption[] = ranked.map((li, i) => ({
    id: `rank-${i + 1}`,
    label: (li.getAttribute('aria-label') ?? '').trim() || getAccessibleText(li) || `Item ${i + 1}`,
    value: `rank-${i + 1}`,
  }));
  return { type: 'ranking', options, metadata: { rankingItemSelector: 'li' } };
}

/** Dropdown: options come from the select element. */
function parseDropdownDetails(select: HTMLSelectElement): QuestionDetails {
  const options: FormOption[] = Array.from(select.options)
    .filter((option) => option.value !== '')
    .map((option, i) => ({
      id: option.value || `option-${i + 1}`,
      label: (option.textContent ?? '').trim() || option.value,
      ...(option.value ? { value: option.value } : {}),
    }));
  return { type: 'dropdown', options };
}

/** Build one choice option from a radio/checkbox input. */
function buildChoiceOption(input: HTMLInputElement, index: number): FormOption {
  return {
    id: input.value || `option-${index + 1}`,
    label: choiceLabelFor(input) || `Option ${index + 1}`,
    ...(input.value ? { value: input.value } : {}),
  };
}

/** Accessible label of a radio/checkbox: its label wrapper or aria-label. */
function choiceLabelFor(input: HTMLInputElement): string {
  const label = input.closest('label');
  if (label) {
    const text = getAccessibleText(label);
    if (text) return text;
  }
  if (input.id && input.ownerDocument) {
    const forLabel = input.ownerDocument.querySelector(`label[for="${input.id}"]`);
    if (forLabel) {
      const text = getAccessibleText(forLabel);
      if (text) return text;
    }
  }
  return (input.getAttribute('aria-label') ?? '').trim() || input.value || '';
}

/** True when the choice input's label embeds a free-text "Other" input. */
function hasOtherTextInput(input: HTMLInputElement): boolean {
  const label = input.closest('label');
  return !!label && !!label.querySelector('input[type="text"]');
}

/** Column labels of a likert grid: table headers or the first row's inputs. */
function readLikertColumns(item: Element, groups: RadioGroup[]): string[] {
  const table = item.querySelector('table');
  if (table) {
    const headerCells = Array.from(table.querySelectorAll('thead th, thead td'));
    const labels = headerCells.map((cell) => getAccessibleText(cell)).filter(Boolean);
    if (labels.length > 0) return labels;
  }
  const first = groups[0];
  if (!first) return [];
  return first.inputs.map((input) => input.getAttribute('aria-label') ?? input.value ?? '').filter(Boolean);
}

/** Row label of a likert row: first table cell, radiogroup label, or index. */
function readLikertRowLabel(group: RadioGroup, index: number): string {
  const first = group.inputs[0];
  if (first) {
    const row = first.closest('tr');
    if (row) {
      const firstCell = row.querySelector('th, td');
      const label = firstCell ? getAccessibleText(firstCell) : '';
      if (label) return label;
    }
    const radiogroup = first.closest('[role="radiogroup"]');
    if (radiogroup) {
      const label = getAccessibleText(radiogroup);
      if (label) return label;
    }
  }
  return `Row ${index + 1}`;
}

/** Map an input element to its normalized question type. */
function textInputType(input: HTMLInputElement): QuestionType {
  const type = (input.getAttribute('type') ?? 'text').toLowerCase();
  switch (type) {
    case 'email':
      return 'email';
    case 'url':
      return 'url';
    case 'number':
      return 'number';
    case 'tel':
      return 'phone';
    case 'date':
      return 'date';
    case 'time':
      return 'time';
    case 'text':
    default:
      return 'short_text';
  }
}

/** Parse the first integer contained in a control label (or null). */
function parseIntegerText(text: string): number | null {
  const match = /-?\d+/.exec(text.replace(/[,\s]/g, ''));
  return match ? Number(match[0]) : null;
}

/** Remove a trailing required-asterisk from a question title. */
function stripRequiredMarker(title: string): string {
  return title.replace(/\s*\*\s*$/, '').trim();
}

/**
 * Derive a stable question id: the aria-labelledby target id (minus a
 * "-title" suffix), then the container id, then a positional fallback.
 */
function deriveQuestionId(item: Element, index: number, titleEl: Element | null): string {
  const labelledby = firstToken(item.getAttribute('aria-labelledby'));
  let sourceId = '';
  if (labelledby && item.ownerDocument) {
    const target = item.ownerDocument.getElementById(labelledby);
    sourceId = target?.id ?? labelledby;
  }
  if (!sourceId && titleEl) sourceId = titleEl.id ?? '';
  if (sourceId) return sourceId.replace(/-(title|questionTitle|label)$/i, '');
  if (item.id) return item.id;
  return `ms-question-${index + 1}`;
}

/** First whitespace-separated token of an attribute value, or ''. */
function firstToken(value: string | null): string {
  const token = (value ?? '').trim().split(/\s+/)[0] ?? '';
  return token;
}

/**
 * CSS selector for a question item: the element id when it is a valid
 * identifier, otherwise its nth-of-type position among same-tag siblings.
 */
function buildQuestionItemSelector(item: Element): string {
  const id = item.getAttribute('id');
  if (id && /^[A-Za-z][A-Za-z0-9_-]*$/.test(id)) return `#${id}`;
  const parent = item.parentElement;
  if (!parent) return '[data-automation-id="questionItem"]';
  let nthOfType = 0;
  for (const child of Array.from(parent.children)) {
    if (child.tagName === item.tagName) {
      nthOfType += 1;
      if (child === item) break;
    }
  }
  return `[data-automation-id="questionItem"]:nth-of-type(${nthOfType})`;
}

/** Form title: the formTitle container, else the page h1. */
function readFormTitle(doc: Document | null): string | undefined {
  if (!doc) return undefined;
  const titleEl = doc.querySelector('[data-automation-id="formTitle"]') ?? doc.querySelector('h1');
  return titleEl ? getAccessibleText(titleEl) || undefined : undefined;
}

/** Section title: the sectionTitle container, else the page h1. */
function readSectionTitle(doc: Document | null): string | undefined {
  if (!doc) return undefined;
  const sectionEl = doc.querySelector('[data-automation-id="sectionTitle"]') ?? doc.querySelector('h1');
  return sectionEl ? getAccessibleText(sectionEl) || undefined : undefined;
}

/** Extract a readable form id from the response URL. */
function extractFormIdFromUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const idParam = parsed.searchParams.get('id');
    if (idParam) {
      const tail = idParam.split(/[\\/]/).filter(Boolean).pop();
      if (tail) return tail;
    }
    const segments = parsed.pathname.split('/').filter((segment) => segment && segment !== 'r' && !segment.endsWith('.aspx'));
    if (segments.length > 0) return segments[segments.length - 1] ?? 'ms-forms';
  } catch {
    // Invalid URL — fall through to the generic id.
  }
  return 'ms-forms';
}
