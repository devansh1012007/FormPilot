import { describe, expect, it } from 'vitest';
import { matchMemorySnippet, matchOptionLabels, matchQuestionEntry, SYNONYMS } from '../../src/answering';
import type { AnswerDataset, AnswerKeyEntry, FormOption, NormalizedQuestion } from '../../src/shared/types';
import { normalizeText } from '../../src/shared/utils';

function entry(questionText: string, answers: string[]): AnswerKeyEntry {
  return { questionText, normalizedQuestionText: normalizeText(questionText), answers, source: 'key.json' };
}

function dataset(entries: AnswerKeyEntry[]): AnswerDataset {
  return { entries, source: 'key.json', format: 'json' };
}

function question(overrides: Partial<NormalizedQuestion> = {}): NormalizedQuestion {
  return {
    id: 'q1',
    title: 'What is your favorite color?',
    type: 'single_choice',
    required: false,
    locator: { strategy: 'css', selector: '#q1' },
    options: [
      { id: 'opt-red', label: 'Red' },
      { id: 'opt-blue', label: 'Blue' },
      { id: 'opt-green', label: 'Green' },
    ],
    ...overrides,
  };
}

describe('matchQuestionEntry ladder', () => {
  it('returns none for an empty dataset', () => {
    const result = matchQuestionEntry(question(), dataset([]));
    expect(result).toEqual({ entry: null, matchType: 'none', score: 0 });
  });

  it('prefers the exact match over a fuzzy one regardless of order', () => {
    const exact = entry('What is your favorite color?', ['Blue']);
    const fuzzy = entry('What is your favorite color pick', ['Green']);
    const ordered = matchQuestionEntry(question(), dataset([fuzzy, exact]));
    expect(ordered.entry?.questionText).toBe('What is your favorite color?');
    expect(ordered.matchType).toBe('exact');
    expect(ordered.score).toBe(1);
  });

  it('scores normalized equality at 0.95', () => {
    const normalized = entry('What is your FAVORITE color!!', ['Blue']);
    const result = matchQuestionEntry(question(), dataset([normalized]));
    expect(result.matchType).toBe('normalized');
    expect(result.score).toBe(0.95);
    expect(result.entry?.answers).toEqual(['Blue']);
  });

  it('matches fuzzily when the entry has one extra word', () => {
    const fuzzy = entry('What is your favorite color pick', ['Green']);
    const result = matchQuestionEntry(question(), dataset([fuzzy]));
    expect(result.entry?.questionText).toBe('What is your favorite color pick');
    expect(result.matchType).toBe('fuzzy');
    expect(result.score).toBeGreaterThan(0.7);
    expect(result.score).toBeLessThan(0.75);
  });

  it('matches through containment at 0.7', () => {
    const contained = entry('favorite color', ['Blue']);
    const result = matchQuestionEntry(question(), dataset([contained]));
    expect(result.matchType).toBe('fuzzy');
    expect(result.score).toBe(0.7);
  });

  it('does not match short contained texts (no trivial matches)', () => {
    const trivial = entry('is', ['Blue']);
    const result = matchQuestionEntry(question(), dataset([trivial]));
    expect(result.matchType).toBe('none');
  });

  it('compares metadata aliases with the same ladder', () => {
    const aliased = entry('Fav color', ['Blue']);
    const result = matchQuestionEntry(
      question({ metadata: { aliases: ['Fav color'] } }),
      dataset([aliased]),
    );
    expect(result.matchType).toBe('exact');
    expect(result.score).toBe(1);
  });

  it('returns none for unrelated entries', () => {
    const unrelated = entry('Completely unrelated question text', ['Blue']);
    const result = matchQuestionEntry(question(), dataset([unrelated]));
    expect(result.entry).toBeNull();
    expect(result.matchType).toBe('none');
    expect(result.score).toBe(0);
  });
});

describe('matchOptionLabels', () => {
  const options: FormOption[] = [
    { id: 'opt-yes', label: 'Yes' },
    { id: 'opt-no', label: 'No' },
  ];

  it('matches exact labels with score 1', () => {
    expect(matchOptionLabels('Yes', options)).toEqual({ optionId: 'opt-yes', label: 'Yes', score: 1 });
  });

  it('matches after normalization with score 0.95', () => {
    const result = matchOptionLabels('YES!', options);
    expect(result?.optionId).toBe('opt-yes');
    expect(result?.score).toBe(0.95);
  });

  it('matches word-reordered labels via similarity', () => {
    const colorOptions: FormOption[] = [
      { id: 'opt-blue', label: 'Blue' },
      { id: 'opt-blue-color', label: 'Blue Color' },
    ];
    const result = matchOptionLabels('Color Blue', colorOptions);
    expect(result?.optionId).toBe('opt-blue-color');
    expect(result?.score).toBe(0.9);
  });

  it('matches synonyms bidirectionally', () => {
    expect(matchOptionLabels('yep', options)?.optionId).toBe('opt-yes');
    expect(matchOptionLabels('Y', options)?.optionId).toBe('opt-yes');
    expect(matchOptionLabels('nope', options)?.optionId).toBe('opt-no');
    expect(matchOptionLabels('N', options)?.optionId).toBe('opt-no');
  });

  it('matches likert synonyms against option labels', () => {
    const likert: FormOption[] = [
      { id: 'sa', label: 'Strongly agree' },
      { id: 'a', label: 'Agree' },
      { id: 'd', label: 'Disagree' },
      { id: 'sd', label: 'Strongly disagree' },
    ];
    expect(matchOptionLabels('Completely Agree', likert)?.optionId).toBe('sa');
    expect(matchOptionLabels('totally disagree', likert)?.optionId).toBe('sd');
  });

  it('matches country aliases in both directions', () => {
    const countries: FormOption[] = [
      { id: 'us', label: 'United States' },
      { id: 'uk', label: 'United Kingdom' },
    ];
    expect(matchOptionLabels('USA', countries)?.optionId).toBe('us');
    expect(matchOptionLabels('United States of America', countries)?.optionId).toBe('us');
    expect(matchOptionLabels('Britain', countries)?.optionId).toBe('uk');
  });

  it('returns null when nothing matches or options are empty', () => {
    expect(matchOptionLabels('Purple', question().options ?? [])).toBeNull();
    expect(matchOptionLabels('Blue', [])).toBeNull();
    expect(matchOptionLabels('  ', options)).toBeNull();
  });

  it('exposes a modest built-in synonym map', () => {
    expect(SYNONYMS['yes']).toContain('yep');
    expect(SYNONYMS['no']).toContain('false');
    expect(SYNONYMS['strongly agree']).toContain('completely agree');
    expect(SYNONYMS['united kingdom']).toContain('britain');
  });
});

describe('matchMemorySnippet', () => {
  const snippets = [
    { file: 'memory.md', key: 'email', value: 'john@example.com' },
    { file: 'memory.md', key: 'favorite color', value: 'Blue' },
    { file: 'memory.md', key: 'phone number', value: '555-1234' },
  ];

  it('matches a short key contained in the question title', () => {
    const q = question({
      id: 'q-email',
      title: 'What is your email address?',
      type: 'email',
      options: undefined,
    });
    expect(matchMemorySnippet(q, snippets)?.key).toBe('email');
  });

  it('matches multi-word keys via containment', () => {
    expect(matchMemorySnippet(question(), snippets)?.key).toBe('favorite color');
  });

  it('matches exactly when key equals the title', () => {
    const q = question({
      id: 'q-email',
      title: 'email',
      type: 'email',
      options: undefined,
    });
    expect(matchMemorySnippet(q, snippets)?.value).toBe('john@example.com');
  });

  it('returns null when no snippet matches', () => {
    const q = question({
      id: 'q-pizza',
      title: 'What is your favorite pizza topping?',
      type: 'short_text',
      options: undefined,
    });
    expect(matchMemorySnippet(q, snippets)).toBeNull();
    expect(matchMemorySnippet(question(), [])).toBeNull();
  });
});
