import { beforeEach, describe, expect, it } from 'vitest';
import { detectGenericForm } from '../../src/adapters/generic/generic-detector';
import { extractGenericForm } from '../../src/adapters/generic/generic-parser';
import { fillGenericField } from '../../src/adapters/generic/generic-filler';
import { genericAdapter } from '../../src/adapters/generic';
import type { NormalizedAnswer } from '../../src/shared/types';
import { loadFixture, testContext } from './fixtures';

/** Build a manual normalized answer for tests. */
function answer(questionId: string, value: NormalizedAnswer['value']): NormalizedAnswer {
  return { questionId, questionTitle: questionId, value, source: 'manual', confidence: 1 };
}

describe('generic adapter on native-form.html', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('detects a generic web form', async () => {
    const detection = await detectGenericForm(testContext());
    expect(detection.detected).toBe(true);
    expect(detection.platform).toBe('generic-web');
    expect(detection.adapterId).toBe('generic-web');
    expect(detection.confidence).toBe(0.85); // capped from 0.3 + 0.1 * 7
  });

  it('normalizes the form with types, options and constraints', async () => {
    const form = await extractGenericForm(testContext());
    expect(form.platform).toBe('generic-web');
    expect(form.url).toBe('http://localhost/form');
    expect(form.title).toBe('Registration Form');
    expect(form.sections).toHaveLength(1);
    expect(form.sections[0].id).toBe('section-0');
    expect(form.capabilities).toEqual({
      navigation: true,
      previousNavigation: false,
      conditionalQuestions: false,
      fileUpload: true,
      submission: true,
      validation: true,
      imageQuestions: false,
      dynamicQuestions: true,
    });

    const byId = new Map(form.sections[0].questions.map((question) => [question.id, question]));
    expect(byId.get('fullname')?.title).toBe('Full name');
    expect(byId.get('fullname')?.type).toBe('short_text');
    expect(byId.get('fullname')?.required).toBe(true);
    expect(byId.get('fullname')?.locator).toMatchObject({ strategy: 'css', selector: '#fullname' });
    expect(byId.get('email')?.type).toBe('email');
    expect(byId.get('email')?.required).toBe(false);
    expect(byId.get('email')?.constraints).toEqual({ maxLength: 100 });
    expect(byId.get('country')?.type).toBe('dropdown');
    expect(byId.get('country')?.options?.map((option) => option.label)).toEqual([
      'United States',
      'Canada',
      'Germany',
    ]);
    expect(byId.get('plan')?.type).toBe('single_choice');
    expect(byId.get('plan')?.options?.map((option) => option.label)).toEqual(['Basic', 'Pro', 'Enterprise']);
    expect(byId.get('topics')?.type).toBe('multiple_choice');
    expect(byId.get('topics')?.options?.map((option) => option.label)).toEqual(['React', 'Vue', 'Svelte']);
    expect(byId.get('bio')?.type).toBe('long_text');
    expect(byId.get('bio')?.constraints).toEqual({ minLength: 10, maxLength: 500 });
    expect(byId.get('age')?.type).toBe('number');
    expect(byId.get('age')?.constraints).toEqual({ minimum: 18, maximum: 120 });
    expect(byId.get('age')?.required).toBe(true);
  });

  it('checks the matching radio option and verifies it stuck', async () => {
    const form = await extractGenericForm(testContext());
    const plan = form.sections[0].questions.find((question) => question.id === 'plan');
    expect(plan).toBeDefined();

    const result = await fillGenericField(plan!, answer('plan', 'Pro'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    const pro = document.querySelector('input[name="plan"][value="pro"]') as HTMLInputElement;
    const basic = document.querySelector('input[name="plan"][value="basic"]') as HTMLInputElement;
    expect(pro.checked).toBe(true);
    expect(basic.checked).toBe(false);
  });

  it('checks every matching checkbox of a multiple choice group', async () => {
    const form = await extractGenericForm(testContext());
    const topics = form.sections[0].questions.find((question) => question.id === 'topics');
    expect(topics).toBeDefined();

    const result = await fillGenericField(topics!, answer('topics', ['React', 'Svelte']));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect((document.querySelector('input[value="react"]') as HTMLInputElement).checked).toBe(true);
    expect((document.querySelector('input[value="vue"]') as HTMLInputElement).checked).toBe(false);
    expect((document.querySelector('input[value="svelte"]') as HTMLInputElement).checked).toBe(true);
  });

  it('selects the matching dropdown option by label', async () => {
    const form = await extractGenericForm(testContext());
    const country = form.sections[0].questions.find((question) => question.id === 'country');
    expect(country).toBeDefined();

    const result = await fillGenericField(country!, answer('country', 'Canada'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect((document.getElementById('country') as HTMLSelectElement).value).toBe('ca');
  });

  it('fills text inputs with trusted events', async () => {
    const form = await extractGenericForm(testContext());
    const fullname = form.sections[0].questions.find((question) => question.id === 'fullname');
    expect(fullname).toBeDefined();

    const result = await fillGenericField(fullname!, answer('fullname', 'Ada Lovelace'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect((document.getElementById('fullname') as HTMLInputElement).value).toBe('Ada Lovelace');
  });

  it('reports a failure when the element disappeared', async () => {
    const form = await extractGenericForm(testContext());
    const fullname = form.sections[0].questions.find((question) => question.id === 'fullname');
    document.getElementById('fullname')?.remove();

    const result = await fillGenericField(fullname!, answer('fullname', 'Ada'));

    expect(result.success).toBe(false);
    expect(result.message).toBe('element not found');
  });

  it('navigates next by clicking the pager button', async () => {
    const navigation = await genericAdapter.navigate('next');

    expect(navigation.success).toBe(true);
    expect((document.getElementById('next-btn') as HTMLElement).dataset.clicked).toBe('1');
    expect((document.getElementById('submit-btn') as HTMLElement).dataset.clicked).toBeUndefined();
  });

  it('fails navigation when no back button exists', async () => {
    const navigation = await genericAdapter.navigate('previous');
    expect(navigation.success).toBe(false);
    expect(navigation.message).toBe('no previous button found');
  });

  it('validates required questions before and after filling', async () => {
    const form = await extractGenericForm(testContext());
    const fullname = form.sections[0].questions.find((question) => question.id === 'fullname');

    expect((await genericAdapter.validateField(fullname!)).valid).toBe(false);

    await fillGenericField(fullname!, answer('fullname', 'Ada Lovelace'));

    expect((await genericAdapter.validateField(fullname!)).valid).toBe(true);
  });

  it('reports the interactive form state', async () => {
    const state = await genericAdapter.getFormState();

    expect(state.sectionIndex).toBe(0);
    expect(state.totalSections).toBe(1);
    // The country select pre-selects its first option, so it counts as answered.
    expect(state.answeredCount).toBe(1);
    expect(state.requiredRemaining).toBe(2); // fullname + age
    expect(state.canGoNext).toBe(true);
    expect(state.canGoPrevious).toBe(false);
    expect(state.canSubmit).toBe(true);
  });
});

describe('generic adapter on aria-controls.html', () => {
  beforeEach(() => {
    loadFixture('aria-controls');
  });

  it('normalizes ARIA widgets and skips hidden controls', async () => {
    const form = await extractGenericForm(testContext());
    const questions = form.sections[0].questions;
    const ids = questions.map((question) => question.id);

    expect(ids).toContain('fruit-listbox');
    expect(ids).toContain('tos-checkbox');
    expect(ids).toContain('volume-slider');
    expect(ids).toContain('city-input');
    expect(ids).not.toContain('secret-checkbox');

    const fruit = questions.find((question) => question.id === 'fruit-listbox');
    expect(fruit?.type).toBe('dropdown');
    expect(fruit?.title).toBe('Favorite fruit');
    expect(fruit?.required).toBe(true);
    // Cherry is aria-hidden and filtered from the option list.
    expect(fruit?.options?.map((option) => option.label)).toEqual(['Apple', 'Banana']);

    expect(questions.find((question) => question.id === 'tos-checkbox')?.type).toBe('multiple_choice');
    expect(questions.find((question) => question.id === 'volume-slider')?.type).toBe('linear_scale');
    expect(questions.find((question) => question.id === 'city-input')?.type).toBe('dropdown');
  });

  it('clicks the matching listbox option', async () => {
    const form = await extractGenericForm(testContext());
    const fruit = form.sections[0].questions.find((question) => question.id === 'fruit-listbox');

    const result = await fillGenericField(fruit!, answer('fruit-listbox', 'Banana'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.getElementById('opt-banana')?.getAttribute('aria-selected')).toBe('true');
  });

  it('toggles ARIA checkboxes from their accessible names', async () => {
    const form = await extractGenericForm(testContext());
    const tos = form.sections[0].questions.find((question) => question.id === 'tos-checkbox');

    const result = await fillGenericField(tos!, answer('tos-checkbox', 'Accept terms'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect(document.getElementById('tos-checkbox')?.getAttribute('aria-checked')).toBe('true');
  });

  it('types into combobox inputs', async () => {
    const form = await extractGenericForm(testContext());
    const city = form.sections[0].questions.find((question) => question.id === 'city-input');

    const result = await fillGenericField(city!, answer('city-input', 'Berlin'));

    expect(result.success).toBe(true);
    expect(result.verified).toBe(true);
    expect((document.getElementById('city-input') as HTMLInputElement).value).toBe('Berlin');
  });

  it('reports slider fills as unsupported', async () => {
    const form = await extractGenericForm(testContext());
    const slider = form.sections[0].questions.find((question) => question.id === 'volume-slider');

    const result = await fillGenericField(slider!, answer('volume-slider', 50));

    expect(result.success).toBe(false);
    expect(result.message).toBe('unsupported control');
  });

  it('detects nothing on control-free pages', async () => {
    document.body.innerHTML = '<p>No form here.</p>';
    const detection = await detectGenericForm(testContext());
    expect(detection.detected).toBe(false);
    expect(detection.confidence).toBe(0);
  });
});
