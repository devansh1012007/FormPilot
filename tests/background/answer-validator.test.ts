import { describe, expect, it } from 'vitest';
import {
  validateAnswer,
  validateFormAnswers,
} from '../../src/validation/answer-validator';
import type { NormalizedAnswer, NormalizedQuestion } from '../../src/shared/types';
import { makeForm, makeOptions, makeQuestion } from './helpers';

/** Build an answer with sensible defaults. */
function makeAnswer(
  question: NormalizedQuestion,
  value: NormalizedAnswer['value'],
  overrides: Partial<NormalizedAnswer> = {},
): NormalizedAnswer {
  return {
    questionId: question.id,
    questionTitle: question.title,
    value,
    source: 'answer_key',
    confidence: 1,
    ...overrides,
  };
}

describe('validateAnswer', () => {
  it('flags a required question with no answer object', () => {
    const question = makeQuestion('q1', { required: true });
    const issue = validateAnswer(question, undefined);
    expect(issue).not.toBeNull();
    expect(issue?.questionId).toBe('q1');
    expect(issue?.message).toMatch(/unanswered/i);
  });

  it('flags a required question with a null value', () => {
    const question = makeQuestion('q1', { required: true });
    expect(validateAnswer(question, makeAnswer(question, null))).not.toBeNull();
  });

  it('flags a required question with an empty or whitespace string', () => {
    const question = makeQuestion('q1', { required: true });
    expect(validateAnswer(question, makeAnswer(question, ''))).not.toBeNull();
    expect(validateAnswer(question, makeAnswer(question, '   '))).not.toBeNull();
  });

  it('flags a required question with an empty array value', () => {
    const question = makeQuestion('q1', { type: 'multiple_choice', required: true });
    expect(validateAnswer(question, makeAnswer(question, []))).not.toBeNull();
  });

  it('accepts the number zero as a value for a required question', () => {
    const question = makeQuestion('q1', { type: 'linear_scale', required: true });
    expect(validateAnswer(question, makeAnswer(question, 0))).toBeNull();
  });

  it('accepts an empty answer for an optional question', () => {
    const question = makeQuestion('q1', { required: false });
    expect(validateAnswer(question, undefined)).toBeNull();
    expect(validateAnswer(question, makeAnswer(question, ''))).toBeNull();
    expect(validateAnswer(question, makeAnswer(question, null))).toBeNull();
  });

  it('flags a pattern violation', () => {
    const question = makeQuestion('q1', {
      constraints: { pattern: '^[A-Z]{2}-\\d{4}$' },
    });
    const issue = validateAnswer(question, makeAnswer(question, 'zz-1234'));
    expect(issue?.message).toMatch(/pattern/i);
  });

  it('accepts a value matching the pattern', () => {
    const question = makeQuestion('q1', { constraints: { pattern: '^[A-Z]{2}-\\d{4}$' } });
    expect(validateAnswer(question, makeAnswer(question, 'AB-2024'))).toBeNull();
  });

  it('ignores an invalid pattern regex instead of throwing', () => {
    const question = makeQuestion('q1', { constraints: { pattern: '([unclosed' } });
    expect(() => validateAnswer(question, makeAnswer(question, 'anything'))).not.toThrow();
    expect(validateAnswer(question, makeAnswer(question, 'anything'))).toBeNull();
  });

  it('flags numbers below the minimum and above the maximum', () => {
    const question = makeQuestion('q1', {
      type: 'number',
      constraints: { minimum: 1, maximum: 10 },
    });
    expect(validateAnswer(question, makeAnswer(question, 0))?.message).toMatch(/minimum/);
    expect(validateAnswer(question, makeAnswer(question, 11))?.message).toMatch(/maximum/);
    expect(validateAnswer(question, makeAnswer(question, 5))).toBeNull();
  });

  it('flags strings shorter and longer than the length constraints', () => {
    const question = makeQuestion('q1', { constraints: { minLength: 2, maxLength: 4 } });
    expect(validateAnswer(question, makeAnswer(question, 'a'))?.message).toMatch(/minimum/);
    expect(validateAnswer(question, makeAnswer(question, 'abcde'))?.message).toMatch(/maximum/);
    expect(validateAnswer(question, makeAnswer(question, 'abc'))).toBeNull();
  });

  it('flags an option id that does not map to an existing option', () => {
    const question = makeQuestion('q1', {
      type: 'single_choice',
      options: makeOptions('Blue', 'Red'),
    });
    const answer = makeAnswer(question, 'Purple', { optionIds: ['purple'] });
    const issue = validateAnswer(question, answer);
    expect(issue?.message).toMatch(/unknown option/i);
  });

  it('accepts option ids that map to existing options', () => {
    const question = makeQuestion('q1', {
      type: 'single_choice',
      options: makeOptions('Blue', 'Red'),
    });
    const answer = makeAnswer(question, 'Blue', { optionIds: ['blue'] });
    expect(validateAnswer(question, answer)).toBeNull();
  });

  it('flags an invalid email address', () => {
    const question = makeQuestion('q1', { type: 'email' });
    expect(validateAnswer(question, makeAnswer(question, 'not-an-email'))?.message).toMatch(
      /email/i,
    );
    expect(validateAnswer(question, makeAnswer(question, 'jane@example.com'))).toBeNull();
  });

  it('flags an invalid url', () => {
    const question = makeQuestion('q1', { type: 'url' });
    expect(validateAnswer(question, makeAnswer(question, 'not a url'))?.message).toMatch(/url/i);
    expect(validateAnswer(question, makeAnswer(question, 'https://example.com/page'))).toBeNull();
  });

  it('flags a non-ISO date', () => {
    const question = makeQuestion('q1', { type: 'date' });
    expect(validateAnswer(question, makeAnswer(question, '15/03/2024'))?.message).toMatch(
      /iso/i,
    );
    expect(validateAnswer(question, makeAnswer(question, '2024-03-15'))).toBeNull();
    expect(validateAnswer(question, makeAnswer(question, '2024-13-45'))?.message).toMatch(/iso/i);
  });

  it('flags a non-numeric answer for a number question', () => {
    const question = makeQuestion('q1', { type: 'number' });
    expect(validateAnswer(question, makeAnswer(question, 'abc'))?.message).toMatch(/number/i);
    expect(validateAnswer(question, makeAnswer(question, '42'))).toBeNull();
  });
});

describe('validateFormAnswers', () => {
  it('collects an issue per unanswered required question across all sections', () => {
    const required = makeQuestion('q-required', { required: true });
    const optional = makeQuestion('q-optional', { required: false });
    const other = makeQuestion('q-other', { required: true });
    const form = makeForm([[required, optional], [other]]);

    const issues = validateFormAnswers(form, {});
    expect(issues.map((issue) => issue.questionId).sort()).toEqual(['q-other', 'q-required']);
  });

  it('returns no issues when everything required is answered', () => {
    const required = makeQuestion('q-required', { required: true });
    const optional = makeQuestion('q-optional', { required: false });
    const form = makeForm([[required, optional]]);

    const answers: Record<string, NormalizedAnswer> = {
      'q-required': makeAnswer(required, 'yes'),
    };
    expect(validateFormAnswers(form, answers)).toEqual([]);
  });
});
