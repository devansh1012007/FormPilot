import { beforeEach, describe, expect, it } from 'vitest';
import { extractFields, findFormRoots } from '../../src/content/dom-scanner';
import { loadFixture } from './fixtures';

describe('dom-scanner on native-form.html', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('finds the <form> as the single best root', () => {
    const roots = findFormRoots(document);
    expect(roots).toHaveLength(1);
    expect(roots[0].tagName).toBe('FORM');
    expect(roots[0].id).toBe('registration');
  });

  it('extracts every field with the correct type', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    expect(fields).toHaveLength(7);

    const find = (id: string) => fields.find((field) => field.element.id === id);
    expect(find('fullname')?.type).toBe('short_text');
    expect(find('email')?.type).toBe('email');
    expect(find('country')?.type).toBe('dropdown');
    expect(find('bio')?.type).toBe('long_text');
    expect(find('age')?.type).toBe('number');
    expect(fields.filter((field) => field.type === 'single_choice')).toHaveLength(1);
    expect(fields.filter((field) => field.type === 'multiple_choice')).toHaveLength(1);
  });

  it('resolves labels through the label[for] and placeholder rungs', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    const find = (id: string) => fields.find((field) => field.element.id === id);
    expect(find('fullname')?.label).toBe('Full name');
    expect(find('country')?.label).toBe('Country');
    expect(find('bio')?.label).toBe('Bio');
    expect(find('age')?.label).toBe('Age');
    // The email input has no label: the ladder falls through to placeholder.
    expect(find('email')?.label).toBe('you@example.com');
  });

  it('groups the radio group into one single_choice question with three options', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    const plan = fields.find((field) => field.type === 'single_choice');
    expect(plan).toBeDefined();
    expect(plan?.element.getAttribute('name')).toBe('plan');
    expect(plan?.controls).toHaveLength(3);
    expect(plan?.label).toBe('Plan');
  });

  it('groups the checkbox group into one multiple_choice question', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    const topics = fields.find((field) => field.type === 'multiple_choice');
    expect(topics).toBeDefined();
    expect(topics?.element.getAttribute('name')).toBe('topics');
    expect(topics?.controls).toHaveLength(3);
    expect(topics?.label).toBe('Topics');
  });

  it('marks required fields from the required attribute', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    const find = (id: string) => fields.find((field) => field.element.id === id);
    expect(find('fullname')?.required).toBe(true);
    expect(find('age')?.required).toBe(true);
    expect(find('email')?.required).toBe(false);
    expect(find('country')?.required).toBe(false);
  });

  it('tags name-like text inputs with semantic metadata', () => {
    const fields = extractFields(findFormRoots(document)[0]);
    const fullname = fields.find((field) => field.element.id === 'fullname');
    expect(fullname?.type).toBe('short_text');
    expect(fullname?.metadata).toEqual({ semantic: 'name' });
  });
});

describe('dom-scanner fallback roots', () => {
  it('derives a container root when no <form> exists', () => {
    document.documentElement.innerHTML =
      '<head><title>Loose Controls</title></head><body><div id="panel">' +
      '<input type="text" id="a" /><input type="text" id="b" /><input type="text" id="c" />' +
      '</div></body>';
    const roots = findFormRoots(document);
    expect(roots).toHaveLength(1);
    expect(roots[0].id).toBe('panel');
    expect(extractFields(roots[0])).toHaveLength(3);
  });

  it('returns no roots for control-free pages', () => {
    document.documentElement.innerHTML =
      '<head><title>Empty</title></head><body><p>Just text.</p></body>';
    expect(findFormRoots(document)).toHaveLength(0);
  });
});
