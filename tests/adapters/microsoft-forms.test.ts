/**
 * Tests for the Microsoft Forms platform adapter.
 *
 * Fixtures are realistic MS Forms page shells loaded into the jsdom global
 * document; the adapter runs against them through a BrowserContext exactly
 * like a content script would. Delegated click listeners simulate the React
 * state updates (aria-pressed) that the real frontend performs.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { microsoftFormsAdapter } from '../../src/adapters/microsoft-forms';
import type { BrowserContext, NormalizedAnswer, NormalizedQuestion } from '../../src/shared/types';

const FIXTURE_URL = 'https://forms.office.com/r/FAKE';

/**
 * Absolute file URL of the fixtures directory. Built from import.meta.url by
 * string manipulation because relative resolution against a file URL is not
 * supported by the URL implementation the jsdom environment installs.
 */
const FIXTURES_URL = (() => {
  const adaptersDir = import.meta.url.slice(0, import.meta.url.lastIndexOf('/'));
  const testsDir = adaptersDir.slice(0, adaptersDir.lastIndexOf('/'));
  return new URL(`${testsDir}/fixtures/microsoft-forms/`);
})();

/** Load a fixture page into the global document and return its context. */
function loadFixture(name: 'basic' | 'advanced'): BrowserContext {
  const html = readFileSync(new URL(`${name}.html`, FIXTURES_URL), 'utf8');
  document.documentElement.innerHTML = html.replace(/^<!DOCTYPE html>\s*/i, '');
  return { url: FIXTURE_URL, getDocument: () => document };
}

/** Build a simple answer-key sourced answer for a question. */
function makeAnswer(question: NormalizedQuestion, value: NormalizedAnswer['value']): NormalizedAnswer {
  return {
    questionId: question.id,
    questionTitle: question.title,
    value,
    source: 'answer_key',
    confidence: 1,
  };
}

/** Extract the form for a context and return its questions. */
async function extractQuestions(context: BrowserContext): Promise<NormalizedQuestion[]> {
  const form = await microsoftFormsAdapter.extractForm(context);
  return form.sections[0]?.questions ?? [];
}

/** Find a question by type; fails the test when extraction missed it. */
function questionOfType(questions: NormalizedQuestion[], type: NormalizedQuestion['type']): NormalizedQuestion {
  const found = questions.find((question) => question.type === type);
  if (!found) throw new Error(`expected an extracted question of type "${type}"`);
  return found;
}

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

describe('microsoft forms detection', () => {
  it('detects a Microsoft Forms page at >= 0.9 confidence with URL and DOM cues', async () => {
    const context = loadFixture('basic');
    const result = await microsoftFormsAdapter.detect(context);
    expect(result.detected).toBe(true);
    expect(result.confidence).toBeGreaterThanOrEqual(0.9);
    expect(result.confidence).toBeLessThanOrEqual(1);
    expect(result.platform).toBe('microsoft-forms');
    expect(result.adapterId).toBe('microsoft-forms');
    expect(result.formTitle).toBe('Team Feedback Survey');
    expect(result.details).toBeTruthy();
  });

  it('reports 0.5 confidence for the URL alone, below the platform threshold', async () => {
    document.documentElement.innerHTML = '<head></head><body></body>';
    const context: BrowserContext = { url: 'https://forms.microsoft.com/Pages/ResponsePage.aspx', getDocument: () => document };
    const result = await microsoftFormsAdapter.detect(context);
    expect(result.confidence).toBe(0.5);
    expect(result.detected).toBe(false);
  });

  it('keeps DOM-only cues below the platform threshold without a Microsoft Forms URL', async () => {
    const context: BrowserContext = { url: 'https://example.com/survey', getDocument: () => document };
    // Reload the basic fixture so the DOM cues are present.
    loadFixture('basic');
    const result = await microsoftFormsAdapter.detect(context);
    expect(result.confidence).toBeCloseTo(0.45, 5);
    expect(result.detected).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Extraction
// ---------------------------------------------------------------------------

describe('microsoft forms extraction (basic page)', () => {
  it('normalizes single choice, short text and long text questions', async () => {
    const context = loadFixture('basic');
    const form = await microsoftFormsAdapter.extractForm(context);

    expect(form.platform).toBe('microsoft-forms');
    expect(form.url).toBe(FIXTURE_URL);
    expect(form.id).toBe('FAKE');
    expect(form.title).toBe('Team Feedback Survey');
    expect(form.sections).toHaveLength(1);
    expect(form.sections[0]?.title).toBe('Tell us about your experience');

    const questions = form.sections[0]?.questions ?? [];
    expect(questions).toHaveLength(3);

    const choice = questions.find((q) => q.title === 'How satisfied are you?');
    expect(choice).toBeDefined();
    expect(choice?.type).toBe('single_choice');
    expect(choice?.required).toBe(true);
    expect(choice?.options?.map((option) => option.label)).toEqual([
      'Very satisfied',
      'Neutral',
      'Very dissatisfied',
    ]);
    expect(choice?.locator.strategy).toBe('css');
    expect(choice?.locator.metadata?.ariaLabelledby).toBe('q1-title');
    expect(choice?.locator.metadata?.questionIndex).toBe(0);

    const shortText = questions.find((q) => q.type === 'short_text');
    expect(shortText?.title).toBe('What is your full name?');
    expect(shortText?.required).toBe(true);

    const longText = questions.find((q) => q.type === 'long_text');
    expect(longText?.title).toBe('Anything else you would like us to know?');
    expect(longText?.required).toBe(false);

    expect(form.capabilities).toMatchObject({
      navigation: true,
      previousNavigation: true,
      conditionalQuestions: true,
      fileUpload: true,
      submission: true,
      validation: true,
      imageQuestions: false,
      dynamicQuestions: true,
    });
  });
});

describe('microsoft forms extraction (advanced page)', () => {
  it('normalizes rating, likert, date and multiple choice questions', async () => {
    const context = loadFixture('advanced');
    const form = await microsoftFormsAdapter.extractForm(context);

    expect(form.title).toBe('Event Feedback Survey');
    expect(form.sections[0]?.title).toBe('Event Feedback Survey');

    const questions = form.sections[0]?.questions ?? [];
    expect(questions).toHaveLength(4);

    const rating = questions.find((q) => q.type === 'rating');
    expect(rating?.required).toBe(true);
    expect(rating?.constraints?.minimum).toBe(1);
    expect(rating?.constraints?.maximum).toBe(5);

    const likert = questions.find((q) => q.type === 'likert');
    expect(likert?.options?.map((option) => option.label)).toEqual(['Speakers', 'Venue', 'Catering']);
    expect(likert?.metadata?.likertColumns).toEqual(['Poor', 'Okay', 'Great']);

    expect(questions.find((q) => q.type === 'date')).toBeDefined();
    expect(questions.find((q) => q.type === 'date')?.required).toBe(true);

    const checkbox = questions.find((q) => q.type === 'multiple_choice');
    expect(checkbox?.options?.map((option) => option.label)).toEqual([
      'Keynote',
      'Workshops',
      'Panel discussion',
    ]);
  });
});

// ---------------------------------------------------------------------------
// Filling
// ---------------------------------------------------------------------------

describe('microsoft forms filling', () => {
  it('checks the matching radio for a single choice answer', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);
    const choice = questionOfType(questions, 'single_choice');

    const result = await microsoftFormsAdapter.fillField(choice, makeAnswer(choice, 'Very satisfied'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);

    const radio = document.querySelector<HTMLInputElement>('input[value="very-satisfied"]');
    expect(radio?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="neutral"]')?.checked).toBe(false);
  });

  it('resolves options by option id when the answer provides them', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);
    const choice = questionOfType(questions, 'single_choice');

    const answer: NormalizedAnswer = { ...makeAnswer(choice, null), optionIds: ['neutral'] };
    const result = await microsoftFormsAdapter.fillField(choice, answer);
    expect(result.success).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="neutral"]')?.checked).toBe(true);
  });

  it('clicks the other-option radio and fills its text input', async () => {
    const context = loadFixture('basic');
    // Add an "Other" choice to the radio group before extraction, like the
    // real DOM does when a form author enables the other option.
    const group = document.querySelector('#q1 [role="radiogroup"]');
    group?.insertAdjacentHTML(
      'beforeend',
      '<label data-automation-id="choiceItem">' +
        '<input type="radio" name="satisfaction" value="other" />' +
        '<span data-automation-id="choiceItemLabel">Other</span>' +
        '<input type="text" data-automation-id="otherOptionTextInput" />' +
        '</label>',
    );

    const questions = await extractQuestions(context);
    const choice = questionOfType(questions, 'single_choice');
    expect(choice.options).toHaveLength(4);
    expect(choice.metadata?.hasOtherOption).toBe(true);

    const result = await microsoftFormsAdapter.fillField(choice, makeAnswer(choice, 'Utterly delighted'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="other"]')?.checked).toBe(true);
    expect(
      document.querySelector<HTMLInputElement>('[data-automation-id="otherOptionTextInput"]')?.value,
    ).toBe('Utterly delighted');
  });

  it('sets and verifies text and long text answers', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);
    const shortText = questionOfType(questions, 'short_text');
    const longText = questionOfType(questions, 'long_text');

    const shortResult = await microsoftFormsAdapter.fillField(shortText, makeAnswer(shortText, 'Ada Lovelace'));
    expect(shortResult.success).toBe(true);
    expect(shortResult.verified).toBe(true);
    expect(document.querySelector<HTMLInputElement>('[data-automation-id="questionTextInput"]')?.value).toBe(
      'Ada Lovelace',
    );

    const longResult = await microsoftFormsAdapter.fillField(longText, makeAnswer(longText, 'Keep up the good work'));
    expect(longResult.success).toBe(true);
    expect(document.querySelector<HTMLTextAreaElement>('textarea')?.value).toBe('Keep up the good work');
  });

  it('clicks the correct rating control and verifies its selected state', async () => {
    const context = loadFixture('advanced');
    const questions = await extractQuestions(context);
    const rating = questionOfType(questions, 'rating');

    // Simulate the React state update the real frontend performs on click.
    const stars = Array.from(document.querySelectorAll('#r1 [role="button"]'));
    const host = document.querySelector('[data-automation-id="ratingQuestion"]');
    host?.addEventListener('click', (event) => {
      if (event.type !== 'click') return;
      const target = event.target;
      if (target instanceof Element && stars.includes(target)) {
        for (const star of stars) star.setAttribute('aria-pressed', 'false');
        target.setAttribute('aria-pressed', 'true');
      }
    });

    const before = await microsoftFormsAdapter.validateField(rating);
    expect(before.valid).toBe(false);

    const result = await microsoftFormsAdapter.fillField(rating, makeAnswer(rating, 4));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(stars[3]?.getAttribute('aria-pressed')).toBe('true');
    expect(stars[4]?.getAttribute('aria-pressed')).toBe('false');

    const after = await microsoftFormsAdapter.validateField(rating);
    expect(after.valid).toBe(true);
  });

  it('checks every matched checkbox and leaves the others unchecked', async () => {
    const context = loadFixture('advanced');
    const questions = await extractQuestions(context);
    const checkbox = questionOfType(questions, 'multiple_choice');

    const result = await microsoftFormsAdapter.fillField(
      checkbox,
      makeAnswer(checkbox, ['Keynote', 'Panel discussion']),
    );
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="keynote"]')?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="panel"]')?.checked).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[value="workshops"]')?.checked).toBe(false);
  });

  it('fills likert cells from row:column pairs', async () => {
    const context = loadFixture('advanced');
    const questions = await extractQuestions(context);
    const likert = questionOfType(questions, 'likert');

    const result = await microsoftFormsAdapter.fillField(
      likert,
      makeAnswer(likert, ['Speakers:Great', 'Venue:Okay', 'Catering:Poor']),
    );
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);

    expect(
      document.querySelector<HTMLInputElement>('input[name="likert-speakers"][value="Great"]')?.checked,
    ).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[name="likert-venue"][value="Okay"]')?.checked).toBe(
      true,
    );
    expect(document.querySelector<HTMLInputElement>('input[name="likert-catering"][value="Poor"]')?.checked).toBe(
      true,
    );
    expect(document.querySelector<HTMLInputElement>('input[name="likert-speakers"][value="Poor"]')?.checked).toBe(
      false,
    );
  });

  it('fills a date input with a normalized ISO date', async () => {
    const context = loadFixture('advanced');
    const questions = await extractQuestions(context);
    const date = questionOfType(questions, 'date');

    const result = await microsoftFormsAdapter.fillField(date, makeAnswer(date, '2024-06-15'));
    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.querySelector<HTMLInputElement>('input[type="date"]')?.value).toBe('2024-06-15');
  });

  it('fails when no option matches and no other option exists', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);
    const choice = questionOfType(questions, 'single_choice');

    const result = await microsoftFormsAdapter.fillField(choice, makeAnswer(choice, 'Pineapple pizza'));
    expect(result.success).toBe(false);
    expect(result.verified).toBeFalsy();
    expect(result.message).toMatch(/no option matches/i);
  });
});

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

describe('microsoft forms navigation', () => {
  it('navigates to the next page and detects the changed question set', async () => {
    const context = loadFixture('basic');
    await microsoftFormsAdapter.extractForm(context);

    // Simulate the React re-render MS Forms performs when a page is flipped.
    const root = document.getElementById('formRoot');
    root?.addEventListener('click', (event) => {
      if (event.type !== 'click') return;
      const target = event.target;
      const button = target instanceof Element ? target.closest('button') : null;
      if (button && (button.textContent ?? '').trim() === 'Next') {
        const list = document.querySelector('.question-list');
        if (list) {
          list.innerHTML =
            '<div data-automation-id="questionItem" id="p2q1" aria-labelledby="p2q1-title">' +
            '<div data-automation-id="questionTitle" id="p2q1-title">What is your favorite color? *</div>' +
            '<input type="text" data-automation-id="questionTextInput" />' +
            '</div>';
        }
      }
    });

    const result = await microsoftFormsAdapter.navigate('next');
    expect(result.success).toBe(true);
    expect(result.formChanged).toBe(true);

    // The new page re-extracts, validates and fills against the live DOM.
    const questions = await extractQuestions(context);
    expect(questions).toHaveLength(1);
    expect(questions[0]?.title).toBe('What is your favorite color?');

    const validation = await microsoftFormsAdapter.validateField(questions[0]);
    expect(validation.valid).toBe(false);

    await microsoftFormsAdapter.fillField(questions[0], makeAnswer(questions[0], 'Blue'));
    const validationAfter = await microsoftFormsAdapter.validateField(questions[0]);
    expect(validationAfter.valid).toBe(true);
  });

  it('refuses to navigate when the button is disabled', async () => {
    const context = loadFixture('basic');
    await microsoftFormsAdapter.extractForm(context);
    document.querySelector('[data-automation-id="next-button"]')?.setAttribute('aria-disabled', 'true');

    const result = await microsoftFormsAdapter.navigate('next');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/disabled/i);
  });

  it('fails when the navigation button is missing', async () => {
    const context = loadFixture('basic');
    await microsoftFormsAdapter.extractForm(context);
    document.querySelector('[data-automation-id="back-button"]')?.remove();

    const result = await microsoftFormsAdapter.navigate('previous');
    expect(result.success).toBe(false);
    expect(result.message).toMatch(/no previous button/i);
  });
});

// ---------------------------------------------------------------------------
// Validation and form state
// ---------------------------------------------------------------------------

describe('microsoft forms validation and state', () => {
  it('flags unfilled required questions and passes optional or answered ones', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);
    const shortText = questionOfType(questions, 'short_text');
    const longText = questionOfType(questions, 'long_text');

    const required = await microsoftFormsAdapter.validateField(shortText);
    expect(required.valid).toBe(false);
    expect(required.message).toMatch(/unanswered/i);

    const optional = await microsoftFormsAdapter.validateField(longText);
    expect(optional.valid).toBe(true);

    await microsoftFormsAdapter.fillField(shortText, makeAnswer(shortText, 'Ada Lovelace'));
    const answered = await microsoftFormsAdapter.validateField(shortText);
    expect(answered.valid).toBe(true);
  });

  it('snapshots the form state of the basic page', async () => {
    const context = loadFixture('basic');
    const questions = await extractQuestions(context);

    const initial = await microsoftFormsAdapter.getFormState();
    expect(initial.sectionIndex).toBe(0);
    expect(initial.totalSections).toBe(1);
    expect(initial.currentSectionTitle).toBe('Tell us about your experience');
    expect(initial.answeredCount).toBe(0);
    expect(initial.requiredRemaining).toBe(2);
    expect(initial.canGoNext).toBe(true);
    expect(initial.canGoPrevious).toBe(true);
    expect(initial.canSubmit).toBe(false);

    const choice = questionOfType(questions, 'single_choice');
    const shortText = questionOfType(questions, 'short_text');
    await microsoftFormsAdapter.fillField(choice, makeAnswer(choice, 'Neutral'));
    await microsoftFormsAdapter.fillField(shortText, makeAnswer(shortText, 'Ada Lovelace'));

    const filled = await microsoftFormsAdapter.getFormState();
    expect(filled.answeredCount).toBe(2);
    expect(filled.requiredRemaining).toBe(0);
  });

  it('snapshots the advanced page with progress indicator and submit button', async () => {
    const context = loadFixture('advanced');
    await microsoftFormsAdapter.extractForm(context);

    const state = await microsoftFormsAdapter.getFormState();
    expect(state.sectionIndex).toBe(1);
    expect(state.totalSections).toBe(2);
    expect(state.answeredCount).toBe(0);
    expect(state.requiredRemaining).toBe(2);
    expect(state.canGoNext).toBe(false);
    expect(state.canGoPrevious).toBe(true);
    expect(state.canSubmit).toBe(true);
  });

  it('declares the Microsoft Forms capabilities', () => {
    const capabilities = microsoftFormsAdapter.getCapabilities();
    expect(capabilities).toEqual({
      navigation: true,
      previousNavigation: true,
      conditionalQuestions: true,
      fileUpload: true,
      submission: true,
      validation: true,
      imageQuestions: false,
      dynamicQuestions: true,
    });
    expect(microsoftFormsAdapter.id).toBe('microsoft-forms');
    expect(microsoftFormsAdapter.name).toBe('Microsoft Forms');
    expect(microsoftFormsAdapter.version).toBe('1.0.0');
  });
});
