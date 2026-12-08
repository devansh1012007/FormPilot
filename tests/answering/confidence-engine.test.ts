import { describe, expect, it } from 'vitest';
import { checkConstraints, classify, scoreAnswer } from '../../src/answering';

function params(overrides: Partial<Parameters<typeof scoreAnswer>[0]> = {}) {
  return {
    matchType: 'exact' as const,
    matchScore: 1,
    optionResolved: true,
    required: true,
    constraintsSatisfied: true,
    ...overrides,
  };
}

describe('scoreAnswer base scores', () => {
  it('scores exact and manual matches at 1', () => {
    expect(scoreAnswer(params({ matchType: 'exact' }))).toBe(1);
    expect(scoreAnswer(params({ matchType: 'manual' }))).toBe(1);
  });

  it('scores normalized matches at 0.92', () => {
    expect(scoreAnswer(params({ matchType: 'normalized' }))).toBe(0.92);
  });

  it('clamps fuzzy scores to 0.6..0.9 based on the match score', () => {
    expect(scoreAnswer(params({ matchType: 'fuzzy', matchScore: 0.5 }))).toBe(0.6);
    expect(scoreAnswer(params({ matchType: 'fuzzy', matchScore: 0.7 }))).toBe(0.7);
    expect(scoreAnswer(params({ matchType: 'fuzzy', matchScore: 0.99 }))).toBe(0.9);
  });

  it('scores semantic at 0.8 and memory at 0.75', () => {
    expect(scoreAnswer(params({ matchType: 'semantic' }))).toBe(0.8);
    expect(scoreAnswer(params({ matchType: 'memory' }))).toBe(0.75);
  });

  it('scores none at 0', () => {
    expect(scoreAnswer(params({ matchType: 'none' }))).toBe(0);
  });
});

describe('scoreAnswer penalties', () => {
  it('subtracts 0.2 when the option is not resolved', () => {
    expect(scoreAnswer(params({ optionResolved: false }))).toBe(0.8);
  });

  it('subtracts 0.25 when constraints are violated', () => {
    expect(scoreAnswer(params({ constraintsSatisfied: false }))).toBe(0.75);
  });

  it('combines both penalties', () => {
    expect(scoreAnswer(params({ matchType: 'normalized', optionResolved: false, constraintsSatisfied: false }))).toBe(0.47);
  });

  it('clamps the result to 0..1', () => {
    expect(scoreAnswer(params({ matchType: 'none', optionResolved: false, constraintsSatisfied: false }))).toBe(0);
    expect(scoreAnswer(params({ matchType: 'manual' }))).toBe(1);
  });
});

describe('classify boundaries', () => {
  it('auto-accepts at 0.85 and above', () => {
    expect(classify(1, 0.7)).toBe('auto');
    expect(classify(0.85, 0.5)).toBe('auto');
  });

  it('marks for review between the threshold and 0.85', () => {
    expect(classify(0.849, 0.7)).toBe('review');
    expect(classify(0.7, 0.7)).toBe('review');
    expect(classify(0.5, 0.5)).toBe('review');
  });

  it('marks below the threshold as unresolved', () => {
    expect(classify(0.699, 0.7)).toBe('unresolved');
    expect(classify(0.49, 0.5)).toBe('unresolved');
    expect(classify(0, 0.7)).toBe('unresolved');
  });
});

describe('checkConstraints', () => {
  it('passes when no constraints apply', () => {
    expect(checkConstraints('anything')).toBe(true);
    expect(checkConstraints(null, { minLength: 3 })).toBe(true);
  });

  it('validates patterns, lengths and numeric ranges', () => {
    expect(checkConstraints('abc123', { pattern: '^[a-z0-9]+$' })).toBe(true);
    expect(checkConstantsFail('ABC', { pattern: '^[a-z]+$' }));
    expect(checkConstraints('ab', { minLength: 3 })).toBe(false);
    expect(checkConstraints('abc', { minLength: 3 })).toBe(true);
    expect(checkConstraints('abcd', { maxLength: 3 })).toBe(false);
    expect(checkConstraints(5, { minimum: 1, maximum: 5 })).toBe(true);
    expect(checkConstraints(6, { minimum: 1, maximum: 5 })).toBe(false);
    expect(checkConstraints('7', { maximum: 10 })).toBe(true);
  });

  it('checks every element of multi-value answers', () => {
    expect(checkConstraints(['Red', 'Blue'], { pattern: '^(Red|Blue|Green)$' })).toBe(true);
    expect(checkConstraints(['Red', 'Purple'], { pattern: '^(Red|Blue|Green)$' })).toBe(false);
  });

  it('ignores invalid regex patterns gracefully', () => {
    expect(checkConstraints('abc', { pattern: '([unclosed' })).toBe(true);
  });
});

function checkConstantsFail(value: string, constraints: { pattern: string }): boolean {
  return !checkConstraints(value, constraints);
}
