/**
 * Tests for the Google Forms platform adapter.
 *
 * Fixtures under tests/fixtures/google-forms mimic the new Google Forms DOM
 * (assigned to document.documentElement.innerHTML). Google Forms' own script
 * behaviour (radio exclusivity, checkbox toggling, option selection, section
 * swaps) is simulated with plain event listeners because fixtures are static.
 */
import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it } from 'vitest';
import { googleFormsAdapter } from '../../src/adapters/google-forms';
import { AdapterRegistry } from '../../src/adapters/adapter-registry';
import type {
  BrowserContext,
  DetectionResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
} from '../../src/shared/types';

/**
 * Absolute file URL of the fixtures directory. Built from import.meta.url by
 * string manipulation because relative resolution against a file URL is not
 * supported by the URL implementation the jsdom environment installs.
 */
const FIXTURES_URL = (() => {
  const adaptersDir = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
  const testsDir = adaptersDir.slice(0, adaptersDir.lastIndexOf('/'));
  return new URL(`${testsDir}/fixtures/google-forms/`);
})();

const basicHtml = readFileSync(new URL('basic.html', FIXTURES_URL), 'utf-8');
const advancedHtml = readFileSync(new URL('advanced.html', FIXTURES_URL), 'utf-8');

const GOOGLE_FORMS_URL = 'https://docs.google.com/forms/d/e/1FAIpQLSfFAKE/viewform';

/** Reset the document and load a fixture; returns a BrowserContext for it. */
function loadFixture(html: string, url: string = GOOGLE_FORMS_URL): BrowserContext {
  document.documentElement.innerHTML = html;
  return { url, getDocument: () => document };
}

/** Build a normalized answer for a question. */
function makeAnswer(
  question: NormalizedQuestion,
  value: NormalizedAnswer['value'],
  optionIds?: string[],
): NormalizedAnswer {
  return {
    questionId: question.id,
    questionTitle: question.title,
    value,
    optionIds,
    source: 'answer_key',
    confidence: 0.9,
  };
}

/** Look up an extracted question by its data-item-id. */
function findQuestion(form: NormalizedForm, id: string): NormalizedQuestion {
  const question = form.sections[0]?.questions.find((q) => q.id === id);
  if (!question) throw new Error(`question "${id}" not found in extracted form`);
  return question;
}

/** Find a role="button" element by accessible text. */
function findButton(pattern: RegExp): HTMLElement {
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]'));
  const button = buttons.find((b) => {
    const label = b.getAttribute('aria-label') ?? b.textContent ?? '';
    return pattern.test(label);
  });
  if (!button) throw new Error(`button ${pattern} not found`);
  return button;
}

/**
 * Simulate Google Forms' own scripts in jsdom: radios toggle exclusively
 * within their group (radiogroup, grid row or grid), checkboxes toggle
 * individually and listbox options become selected.
 */
function simulateGoogleScripts(): void {
  const radios = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'));
  for (const radio of radios) {
    radio.addEventListener('click', () => {
      const scope = radio.closest('[role="radiogroup"], [role="row"]') ?? radio.parentElement;
      if (!scope) return;
      const siblings = Array.from(scope.querySelectorAll<HTMLElement>('[role="radio"]'));
      for (const sibling of siblings) {
        sibling.setAttribute('aria-checked', sibling === radio ? 'true' : 'false');
      }
    });
  }
  const checkboxes = Array.from(document.querySelectorAll<HTMLElement>('[role="checkbox"]'));
  for (const box of checkboxes) {
    box.addEventListener('click', () => {
      const checked = box.getAttribute('aria-checked') === 'true';
      box.setAttribute('aria-checked', checked ? 'false' : 'true');
    });
  }
  const options = Array.from(document.querySelectorAll<HTMLElement>('[role="option"]'));
  for (const option of options) {
    option.addEventListener('click', () => {
      const scope = option.closest('[role="listbox"]') ?? option.parentElement;
      const siblings = scope ? Array.from(scope.querySelectorAll<HTMLElement>('[role="option"]')) : [option];
      for (const sibling of siblings) {
        sibling.setAttribute('aria-selected', sibling === option ? 'true' : 'false');
      }
    });
  }
}

/** Simulate a section change: any navigation click rewrites the item ids. */
function simulateNavigationClicks(): void {
  const buttons = Array.from(document.querySelectorAll<HTMLElement>('[role="button"]'));
  for (const button of buttons) {
    button.addEventListener('click', () => {
      for (const item of Array.from(document.querySelectorAll<HTMLElement>('div[role="listitem"][data-item-id]'))) {
        const id = item.getAttribute('data-item-id') ?? 'item';
        item.setAttribute('data-item-id', `${id}-v2`);
      }
    });
  }
}

beforeEach(() => {
  document.documentElement.innerHTML = '';
});

describe('googleFormsAdapter.detect', () => {
  it('detects a Google Forms page with high confidence (>= 0.9)', async () => {
    const context = loadFixture(basicHtml);
    const detection: DetectionResult = await googleFormsAdapter.detect(context);
    expect(detection.detected).toBe(true);
    expect(detection.confidence).toBeGreaterThanOrEqual(0.9);
    expect(detection.platform).toBe('google-forms');
    expect(detection.adapterId).toBe('google-forms');
    expect(detection.formTitle).toBe('Feedback Survey');
    expect(detection.details).toContain('google-forms-url');
  });

  it('detects the advanced fixture with high confidence as well', async () => {
    const context = loadFixture(advancedHtml);
    const detection = await googleFormsAdapter.detect(context);
    expect(detection.detected).toBe(true);
    expect(detection.confidence).toBeGreaterThanOrEqual(0.9);
    expect(detection.formTitle).toBe('Team Retreat Survey');
  });

  it('stays at 0.5 for a bare Google URL with no form (below the takeover threshold)', async () => {
    const context = loadFixture('<head><title>Plain page</title></head><body><main><p>No form here.</p></main></body>');
    const detection = await googleFormsAdapter.detect(context);
    expect(detection.detected).toBe(true);
    expect(detection.confidence).toBe(0.5);
    expect(detection.confidence).toBeLessThan(0.7);
  });

  it('scores DOM cues on a foreign URL but never reaches the takeover threshold', async () => {
    const context = loadFixture(basicHtml, 'https://example.com/some-survey');
    const detection = await googleFormsAdapter.detect(context);
    expect(detection.detected).toBe(true);
    expect(detection.confidence).toBe(0.4);
    expect(detection.confidence).toBeLessThan(0.7);
  });

  it('returns detected false for a foreign page without form cues', async () => {
    const context = loadFixture('<head><title>Other</title></head><body><p>hello</p></body>', 'https://example.com/');
    const detection = await googleFormsAdapter.detect(context);
    expect(detection.detected).toBe(false);
    expect(detection.confidence).toBe(0);
  });
});

describe('googleFormsAdapter with the AdapterRegistry', () => {
  it('takes over on a confirmed Google Forms page', async () => {
    const context = loadFixture(basicHtml);
    const registry = new AdapterRegistry();
    registry.register({ adapter: googleFormsAdapter, priority: 100 });
    const best = await registry.detectBest(context);
    expect(best?.adapter.id).toBe('google-forms');
    expect(best?.detection.confidence).toBeGreaterThanOrEqual(0.7);
  });

  it('does not take over on a bare Google URL without a form', async () => {
    const context = loadFixture('<head><title>Plain</title></head><body></body>');
    const registry = new AdapterRegistry();
    registry.register({ adapter: googleFormsAdapter, priority: 100 });
    expect(await registry.detectBest(context)).toBeNull();
  });
});

describe('googleFormsAdapter.extractForm (basic fixture)', () => {
  it('normalizes the three visible questions', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);

    expect(form.platform).toBe('google-forms');
    expect(form.title).toBe('Feedback Survey');
    expect(form.url).toBe(GOOGLE_FORMS_URL);
    expect(form.id).toContain('formResponse');
    expect(form.sections).toHaveLength(1);

    const questions = form.sections[0]?.questions ?? [];
    expect(questions).toHaveLength(3);
    const [name, color, feedback] = questions;

    expect(name.id).toBe('short-text-name');
    expect(name.type).toBe('short_text');
    expect(name.required).toBe(true);
    expect(name.title).toBe('Your name');
    expect(name.locator.strategy).toBe('css');
    expect(name.locator.selector).toContain('[data-item-id="short-text-name"]');

    expect(color.id).toBe('single-choice-color');
    expect(color.type).toBe('single_choice');
    expect(color.required).toBe(false);
    expect(color.options?.map((o) => o.label)).toEqual(['Red', 'Green', 'Blue']);
    expect(color.options?.map((o) => o.id)).toEqual(['red', 'green', 'blue']);
    expect(color.locator.metadata?.listitemIndex).toBe(1);

    expect(feedback.id).toBe('paragraph-feedback');
    expect(feedback.type).toBe('long_text');
    expect(feedback.required).toBe(false);
  });

  it('declares the full Google Forms capability set', () => {
    expect(googleFormsAdapter.getCapabilities()).toEqual({
      navigation: true,
      previousNavigation: true,
      conditionalQuestions: true,
      fileUpload: true,
      submission: true,
      validation: true,
      imageQuestions: true,
      dynamicQuestions: true,
    });
  });

  it('identifies itself correctly', () => {
    expect(googleFormsAdapter.id).toBe('google-forms');
    expect(googleFormsAdapter.name).toBe('Google Forms');
    expect(googleFormsAdapter.version).toBe('1.0.0');
  });

  it('infers semantic text types from input type and label cues', async () => {
    const context = loadFixture(basicHtml);
    const container = document.createElement('div');
    container.innerHTML = `
      <div role="listitem" data-item-id="text-phone"><div role="heading" aria-level="3">Phone</div><input type="text" aria-label="Your phone number"></div>
      <div role="listitem" data-item-id="text-email"><div role="heading" aria-level="3">Email</div><input type="email" aria-label="Email address"></div>
      <div role="listitem" data-item-id="text-date"><div role="heading" aria-level="3">Date</div><input type="text" aria-label="Session date"></div>
      <div role="listitem" data-item-id="text-url"><div role="heading" aria-level="3">Website</div><input type="text" aria-label="Your website"></div>
      <div role="listitem" data-item-id="text-plain"><div role="heading" aria-level="3">Nickname</div><input type="text" aria-label="Nickname"></div>`;
    document.body.appendChild(container);

    const form = await googleFormsAdapter.extractForm(context);
    expect(findQuestion(form, 'text-phone').type).toBe('phone');
    expect(findQuestion(form, 'text-email').type).toBe('email');
    expect(findQuestion(form, 'text-date').type).toBe('date');
    expect(findQuestion(form, 'text-url').type).toBe('url');
    expect(findQuestion(form, 'text-plain').type).toBe('short_text');
  });
});

describe('googleFormsAdapter.extractForm (advanced fixture)', () => {
  it('maps every visible question type and skips hidden sections', async () => {
    const context = loadFixture(advancedHtml);
    const form = await googleFormsAdapter.extractForm(context);

    const questions = form.sections[0]?.questions ?? [];
    expect(questions).toHaveLength(6);
    expect(questions.map((q) => q.id)).not.toContain('hidden-next-section-item');

    const scale = findQuestion(form, 'linear-scale-satisfaction');
    expect(scale.type).toBe('linear_scale');
    expect(scale.constraints?.minimum).toBe(1);
    expect(scale.constraints?.maximum).toBe(5);
    expect(scale.options).toHaveLength(5);
    expect(scale.options?.map((o) => o.label)).toEqual(['1', '2', '3', '4', '5']);

    const food = findQuestion(form, 'multi-choice-food');
    expect(food.type).toBe('multiple_choice');
    expect(food.required).toBe(true);
    expect(food.title).toBe('Which activities did you enjoy?');
    expect(food.options?.map((o) => o.label)).toEqual(['Hiking', 'Kayaking', 'Cooking class']);

    const hear = findQuestion(form, 'single-choice-hear');
    expect(hear.type).toBe('single_choice');
    expect(hear.required).toBe(false);
    expect(hear.locator.metadata?.hasOtherOption).toBe(true);
    expect(hear.locator.metadata?.otherOptionId).toBe('__other_option__');
    expect(hear.options?.map((o) => o.label)).toEqual(['From a colleague', 'Company newsletter', 'Other']);

    const grid = findQuestion(form, 'grid-rating');
    expect(grid.type).toBe('single_choice_grid');
    expect(grid.required).toBe(true);
    expect(grid.options?.map((o) => o.label)).toEqual([
      'Check-in process',
      'Guided hiking tour',
      'Final group dinner',
    ]);
    expect(grid.locator.metadata?.gridColumnLabels).toEqual(['Poor', 'Average', 'Excellent']);

    const city = findQuestion(form, 'dropdown-city');
    expect(city.type).toBe('dropdown');
    expect(city.options?.map((o) => o.label)).toEqual(['Berlin', 'Tokyo', 'New York']);
    expect(city.options?.map((o) => o.id)).toEqual(['berlin', 'tokyo', 'nyc']);

    expect(findQuestion(form, 'unknown-signature').type).toBe('unknown');
  });

  it('captures the current section title', async () => {
    const context = loadFixture(advancedHtml);
    await googleFormsAdapter.extractForm(context);
    const state = await googleFormsAdapter.getFormState();
    expect(state.currentSectionTitle).toBe('Section 2 of 3: Feedback');
  });

  it('parses table-based grids as single_choice_grid', async () => {
    const context = loadFixture(advancedHtml);
    const container = document.createElement('div');
    container.innerHTML = `
      <div role="listitem" data-item-id="table-grid">
        <div role="heading" aria-level="3">Did the table grid work?</div>
        <table>
          <tr>
            <th>Row label</th>
            <td><div role="radio" aria-checked="false" data-value="yes" aria-label="Yes"></div></td>
            <td><div role="radio" aria-checked="false" data-value="no" aria-label="No"></div></td>
          </tr>
        </table>
      </div>`;
    document.body.appendChild(container);

    const form = await googleFormsAdapter.extractForm(context);
    const grid = findQuestion(form, 'table-grid');
    expect(grid.type).toBe('single_choice_grid');
    expect(grid.options?.map((o) => o.label)).toEqual(['Row label']);
    expect(grid.locator.metadata?.gridColumnLabels).toEqual(['Yes', 'No']);
  });
});

describe('googleFormsAdapter.fillField (basic fixture)', () => {
  it('selects the matching radio option and verifies aria-checked', async () => {
    const context = loadFixture(basicHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const color = findQuestion(form, 'single-choice-color');

    const result = await googleFormsAdapter.fillField(color, makeAnswer(color, 'Blue'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(result.questionId).toBe('single-choice-color');

    const radios = Array.from(document.querySelectorAll<HTMLElement>('[role="radio"]'));
    const byValue = Object.fromEntries(radios.map((r) => [r.getAttribute('data-value'), r.getAttribute('aria-checked')]));
    expect(byValue).toEqual({ red: 'false', green: 'false', blue: 'true' });
  });

  it('fails with a clear message when no option matches', async () => {
    const context = loadFixture(basicHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const color = findQuestion(form, 'single-choice-color');

    const result = await googleFormsAdapter.fillField(color, makeAnswer(color, 'Chartreuse'));
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/no matching option/i);
    const radios = Array.from(document.querySelectorAll('[role="radio"]'));
    expect(radios.every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  it('types and verifies a short text answer', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const name = findQuestion(form, 'short-text-name');

    const result = await googleFormsAdapter.fillField(name, makeAnswer(name, 'Alice Smith'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const input = document.querySelector<HTMLInputElement>('input[type="text"]');
    expect(input?.value).toBe('Alice Smith');
  });

  it('fills a long text (paragraph) answer', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const feedback = findQuestion(form, 'paragraph-feedback');

    const result = await googleFormsAdapter.fillField(feedback, makeAnswer(feedback, 'The onboarding was smooth.'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const textarea = document.querySelector<HTMLTextAreaElement>('textarea');
    expect(textarea?.value).toBe('The onboarding was smooth.');
  });

  it('falls back to positional resolution when data-item-id is missing', async () => {
    const context = loadFixture(basicHtml);
    document
      .querySelector('div[role="listitem"][data-item-id="short-text-name"]')
      ?.removeAttribute('data-item-id');

    const form = await googleFormsAdapter.extractForm(context);
    const questions = form.sections[0]?.questions ?? [];
    expect(questions[0]?.id).not.toBe('short-text-name');
    expect(questions[0]?.type).toBe('short_text');
    expect(questions[0]?.locator.metadata?.listitemIndex).toBe(0);

    const result = await googleFormsAdapter.fillField(questions[0], makeAnswer(questions[0], 'Bob Jones'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[type="text"]')?.value).toBe('Bob Jones');
  });
});

describe('googleFormsAdapter.fillField (advanced fixture)', () => {
  it('clicks every matched checkbox for multiple choice answers', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const food = findQuestion(form, 'multi-choice-food');

    const result = await googleFormsAdapter.fillField(food, makeAnswer(food, ['Hiking', 'Cooking class']));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);

    const states = Array.from(document.querySelectorAll<HTMLElement>('[role="checkbox"]')).map(
      (box) => `${box.getAttribute('data-value')}:${box.getAttribute('aria-checked')}`,
    );
    expect(states).toEqual(['hiking:true', 'kayaking:false', 'cooking:true']);
  });

  it('matches options fuzzily when words are reordered', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const food = findQuestion(form, 'multi-choice-food');

    const result = await googleFormsAdapter.fillField(food, makeAnswer(food, 'class cooking'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const cooking = document.querySelector<HTMLElement>('[role="checkbox"][data-value="cooking"]');
    expect(cooking?.getAttribute('aria-checked')).toBe('true');
  });

  it('selects dropdown options', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const city = findQuestion(form, 'dropdown-city');

    const result = await googleFormsAdapter.fillField(city, makeAnswer(city, 'Tokyo'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const tokyo = document.querySelector<HTMLElement>('[role="option"][data-value="tokyo"]');
    expect(tokyo?.getAttribute('aria-selected')).toBe('true');
  });

  it('selects a linear scale value from a numeric answer', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const scale = findQuestion(form, 'linear-scale-satisfaction');

    const result = await googleFormsAdapter.fillField(scale, makeAnswer(scale, 4));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const radio = document.querySelector<HTMLElement>('[role="radio"][data-value="4"]');
    expect(radio?.getAttribute('aria-checked')).toBe('true');
  });

  it('fills the Other option and its free text input', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const hear = findQuestion(form, 'single-choice-hear');

    const result = await googleFormsAdapter.fillField(
      hear,
      makeAnswer(hear, 'A conference poster', ['__other_option__']),
    );
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);

    const otherRadio = document.querySelector<HTMLElement>('[role="radio"][data-value="__other_option__"]');
    expect(otherRadio?.getAttribute('aria-checked')).toBe('true');
    const otherInput = otherRadio?.querySelector<HTMLInputElement>('input[type="text"]');
    expect(otherInput?.value).toBe('A conference poster');
  });

  it('clicks the matching grid cell for a row/column answer', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const grid = findQuestion(form, 'grid-rating');

    const result = await googleFormsAdapter.fillField(grid, makeAnswer(grid, ['Check-in process', 'Excellent']));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);

    const gridEl = document.querySelector<HTMLElement>('[data-item-id="grid-rating"] [role="grid"]');
    const rows = gridEl ? Array.from(gridEl.querySelectorAll<HTMLElement>('[role="radiogroup"]')) : [];
    expect(rows).toHaveLength(3);
    const checkedOf = (row: HTMLElement) =>
      Array.from(row.querySelectorAll<HTMLElement>('[role="radio"]')).map((r) => r.getAttribute('aria-checked'));
    expect(checkedOf(rows[0])).toEqual(['false', 'false', 'true']);
    expect(checkedOf(rows[1])).toEqual(['false', 'false', 'false']);
    expect(checkedOf(rows[2])).toEqual(['false', 'false', 'false']);
  });

  it('rejects grid answers without both a row and a column', async () => {
    const context = loadFixture(advancedHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const grid = findQuestion(form, 'grid-rating');

    const result = await googleFormsAdapter.fillField(grid, makeAnswer(grid, 'Check-in process'));
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/row and a column/i);
  });

  it('parses and fills checkbox grids as multiple_choice_grid', async () => {
    const context = loadFixture(advancedHtml);
    const container = document.createElement('div');
    container.innerHTML = `
      <div role="listitem" data-item-id="checkbox-grid">
        <div role="heading" aria-level="3">Which equipment did you use on which day?</div>
        <div role="grid" aria-label="Equipment days">
          <div role="row">
            <div role="rowheader">Laptop</div>
            <div role="gridcell"><div role="checkbox" aria-checked="false" data-value="mon" aria-label="Monday"></div></div>
            <div role="gridcell"><div role="checkbox" aria-checked="false" data-value="tue" aria-label="Tuesday"></div></div>
          </div>
        </div>
      </div>`;
    document.body.appendChild(container);
    simulateGoogleScripts();

    const form = await googleFormsAdapter.extractForm(context);
    const grid = findQuestion(form, 'checkbox-grid');
    expect(grid.type).toBe('multiple_choice_grid');
    expect(grid.options?.map((o) => o.label)).toEqual(['Laptop']);
    expect(grid.locator.metadata?.gridColumnLabels).toEqual(['Monday', 'Tuesday']);

    const result = await googleFormsAdapter.fillField(grid, makeAnswer(grid, ['Laptop', 'Monday', 'Laptop', 'Tuesday']));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const checked = Array.from(container.querySelectorAll<HTMLElement>('[role="checkbox"]')).map(
      (cell) => cell.getAttribute('aria-checked'),
    );
    expect(checked).toEqual(['true', 'true']);
  });

  it('rejects unknown question types', async () => {
    const context = loadFixture(advancedHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const unknown = findQuestion(form, 'unknown-signature');

    const result = await googleFormsAdapter.fillField(unknown, makeAnswer(unknown, 'signed'));
    expect(result.success).toBe(false);
    expect(result.message).toBe('unsupported question type');
  });
});

describe('googleFormsAdapter.validateField', () => {
  it('flags an unanswered required question as invalid', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const name = findQuestion(form, 'short-text-name');

    const result = await googleFormsAdapter.validateField(name);
    expect(result.questionId).toBe('short-text-name');
    expect(result.valid).toBe(false);
    expect(result.message).toMatch(/required/i);
  });

  it('accepts a required question once it is answered', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const name = findQuestion(form, 'short-text-name');

    await googleFormsAdapter.fillField(name, makeAnswer(name, 'Alice Smith'));
    const result = await googleFormsAdapter.validateField(name);
    expect(result.valid).toBe(true);
  });

  it('accepts an empty optional question', async () => {
    const context = loadFixture(basicHtml);
    const form = await googleFormsAdapter.extractForm(context);
    const feedback = findQuestion(form, 'paragraph-feedback');

    const result = await googleFormsAdapter.validateField(feedback);
    expect(result.valid).toBe(true);
  });

  it('reports missing DOM elements as invalid', async () => {
    const context = loadFixture(basicHtml);
    await googleFormsAdapter.extractForm(context);
    const ghost: NormalizedQuestion = {
      id: 'does-not-exist',
      title: 'Ghost question',
      type: 'short_text',
      required: false,
      locator: { strategy: 'css', selector: 'div[role="listitem"][data-item-id="does-not-exist"]' },
    };

    const result = await googleFormsAdapter.validateField(ghost);
    expect(result.valid).toBe(false);
    expect(result.message).toMatch(/not found/i);
  });
});

describe('googleFormsAdapter.navigate', () => {
  it('reports missing buttons instead of throwing', async () => {
    const context = loadFixture(basicHtml);
    await googleFormsAdapter.extractForm(context);

    const result = await googleFormsAdapter.navigate('previous');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/not found/i);
    expect(result.formChanged).toBeUndefined();
  });

  it('clicks the Next button and detects the form changing', async () => {
    const context = loadFixture(advancedHtml);
    simulateNavigationClicks();
    let clicks = 0;
    const next = findButton(/Next/);
    next.addEventListener('click', () => {
      clicks += 1;
    });
    await googleFormsAdapter.extractForm(context);

    const result = await googleFormsAdapter.navigate('next');
    expect(result.success).toBe(true);
    expect(result.formChanged).toBe(true);
    expect(clicks).toBe(1);
    expect(document.querySelector('[data-item-id="grid-rating"]')).toBeNull();
    expect(document.querySelector('[data-item-id="grid-rating-v2"]')).not.toBeNull();
  });

  it('navigates back when a Back button exists', async () => {
    const context = loadFixture(advancedHtml);
    simulateNavigationClicks();
    await googleFormsAdapter.extractForm(context);

    const result = await googleFormsAdapter.navigate('previous');
    expect(result.success).toBe(true);
    expect(result.formChanged).toBe(true);
  });

  it('respects aria-disabled navigation buttons', async () => {
    const context = loadFixture(advancedHtml);
    let clicks = 0;
    const next = findButton(/Next/);
    next.addEventListener('click', () => {
      clicks += 1;
    });
    next.setAttribute('aria-disabled', 'true');
    await googleFormsAdapter.extractForm(context);

    const result = await googleFormsAdapter.navigate('next');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/disabled/i);
    expect(clicks).toBe(0);
    expect(document.querySelector('[data-item-id="grid-rating"]')).not.toBeNull();
  });
});

describe('googleFormsAdapter.getFormState', () => {
  it('reports counts, buttons and the section title of the advanced fixture', async () => {
    const context = loadFixture(advancedHtml);
    await googleFormsAdapter.extractForm(context);

    const state = await googleFormsAdapter.getFormState();
    expect(state.sectionIndex).toBe(0);
    expect(state.totalSections).toBe(1);
    expect(state.currentSectionTitle).toBe('Section 2 of 3: Feedback');
    expect(state.answeredCount).toBe(0);
    expect(state.requiredRemaining).toBe(2);
    expect(state.canGoNext).toBe(true);
    expect(state.canGoPrevious).toBe(true);
    expect(state.canSubmit).toBe(false);
  });

  it('updates the counts once questions are answered', async () => {
    const context = loadFixture(advancedHtml);
    simulateGoogleScripts();
    const form = await googleFormsAdapter.extractForm(context);
    const food = findQuestion(form, 'multi-choice-food');

    await googleFormsAdapter.fillField(food, makeAnswer(food, ['Hiking', 'Cooking class']));
    const state = await googleFormsAdapter.getFormState();
    expect(state.answeredCount).toBe(1);
    expect(state.requiredRemaining).toBe(1);
  });

  it('treats the Submit button as the way forward on a single-section form', async () => {
    const context = loadFixture(basicHtml);
    await googleFormsAdapter.extractForm(context);

    const state = await googleFormsAdapter.getFormState();
    expect(state.answeredCount).toBe(0);
    expect(state.requiredRemaining).toBe(1);
    expect(state.canGoNext).toBe(true);
    expect(state.canSubmit).toBe(true);
    expect(state.canGoPrevious).toBe(false);
    expect(state.currentSectionTitle).toBeUndefined();
  });
});
