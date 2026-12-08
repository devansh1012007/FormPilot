import { describe, expect, it } from 'vitest';
import { NonAIAnswerEngine } from '../../src/answering';
import type { AnswerDataset, AnswerKeyEntry, NormalizedQuestion } from '../../src/shared/types';
import { normalizeText } from '../../src/shared/utils';

function entry(questionText: string, answers: string[]): AnswerKeyEntry {
  return { questionText, normalizedQuestionText: normalizeText(questionText), answers, source: 'key.json' };
}

function dataset(entries: AnswerKeyEntry[]): AnswerDataset {
  return { entries, source: 'key.json', format: 'json' };
}

function choiceQuestion(overrides: Partial<NormalizedQuestion> = {}): NormalizedQuestion {
  return {
    id: 'q1',
    title: 'What is your favorite color?',
    type: 'single_choice',
    required: true,
    locator: { strategy: 'css', selector: '#q1' },
    options: [
      { id: 'opt-red', label: 'Red' },
      { id: 'opt-blue', label: 'Blue' },
      { id: 'opt-green', label: 'Green' },
    ],
    ...overrides,
  };
}

describe('NonAIAnswerEngine choice questions', () => {
  it('answers an MCQ with the correct optionIds from the answer key', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your favorite color?', ['Blue'])]));
    const answer = engine.answer(choiceQuestion());
    expect(answer).not.toBeNull();
    expect(answer?.optionIds).toEqual(['opt-blue']);
    expect(answer?.value).toBe('Blue');
    expect(answer?.source).toBe('answer_key');
    expect(answer?.sourceRef).toBe('key.json');
    expect(answer?.confidence).toBe(1);
    expect(answer?.needsReview).toBeFalsy();
  });

  it('selects every matched option for multiple choice', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your favorite color?', ['Red', 'Blue', 'Purple'])]));
    const question = choiceQuestion({ id: 'q-multi', type: 'multiple_choice' });
    const answer = engine.answer(question);
    expect(answer?.optionIds).toEqual(['opt-red', 'opt-blue']);
    expect(answer?.value).toEqual(['Red', 'Blue']);
    expect(answer?.confidence).toBe(1);
  });

  it('resolves option labels through synonyms', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('Do you agree?', ['totally agree'])]));
    const question = choiceQuestion({
      id: 'q-likert',
      title: 'Do you agree?',
      type: 'likert',
      options: [
        { id: 'sa', label: 'Strongly agree' },
        { id: 'a', label: 'Agree' },
      ],
    });
    const answer = engine.answer(question);
    expect(answer?.optionIds).toEqual(['sa']);
    expect(answer?.confidence).toBe(1);
  });

  it('returns a numeric value for linear scale questions', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('How happy are you?', ['4'])]));
    const question = choiceQuestion({
      id: 'q-scale',
      title: 'How happy are you?',
      type: 'linear_scale',
      options: [
        { id: 's1', label: '1' },
        { id: 's2', label: '2' },
        { id: 's3', label: '3' },
        { id: 's4', label: '4' },
        { id: 's5', label: '5' },
      ],
    });
    const answer = engine.answer(question);
    expect(answer?.optionIds).toEqual(['s4']);
    expect(answer?.value).toBe(4);
  });

  it('penalizes answers that do not resolve to any option', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your favorite color?', ['Purple'])]));
    const answer = engine.answer(choiceQuestion());
    expect(answer).not.toBeNull();
    expect(answer?.optionIds).toBeUndefined();
    expect(answer?.value).toBe('Purple');
    expect(answer?.confidence).toBe(0.8);
    expect(answer?.needsReview).toBe(true);
  });

  it('tries memory snippets for choice questions when no entry matches', () => {
    const engine = new NonAIAnswerEngine(
      dataset([]),
      [{ file: 'memory.md', key: 'favorite color', value: 'Blue' }],
    );
    const answer = engine.answer(choiceQuestion());
    expect(answer?.optionIds).toEqual(['opt-blue']);
    expect(answer?.source).toBe('memory');
    expect(answer?.sourceRef).toBe('memory.md');
  });
});

describe('NonAIAnswerEngine text questions', () => {
  const emailQuestion: NormalizedQuestion = {
    id: 'q-email',
    title: 'What is your email address?',
    type: 'email',
    required: false,
    locator: { strategy: 'css', selector: '#q-email' },
  };

  it('prefers the answer key primary answer', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your email address?', ['john@example.com', 'john@work.com'])]));
    const answer = engine.answer(emailQuestion);
    expect(answer?.value).toBe('john@example.com');
    expect(answer?.source).toBe('answer_key');
    expect(answer?.confidence).toBe(1);
  });

  it('falls back to the matching memory snippet', () => {
    const engine = new NonAIAnswerEngine(undefined, [
      { file: 'memory.md', key: 'email', value: 'john@example.com' },
    ]);
    const answer = engine.answer(emailQuestion);
    expect(answer?.value).toBe('john@example.com');
    expect(answer?.source).toBe('memory');
    expect(answer?.sourceRef).toBe('memory.md');
    expect(answer?.confidence).toBe(0.75);
    expect(answer?.needsReview).toBe(true);
  });

  it('uses a retrieved chunk only when explicitly mapped via metadata', () => {
    const chunks = [{ source: 'handbook.txt', text: 'The company was founded in 2015.', score: 0.9 }];
    const mapped: NormalizedQuestion = {
      ...emailQuestion,
      id: 'q-mapped',
      title: 'When was the company founded?',
      type: 'short_text',
      metadata: { retrievedChunkIndex: 0 },
    };
    const unmapped: NormalizedQuestion = { ...mapped, id: 'q-unmapped', metadata: {} };

    const engine = new NonAIAnswerEngine(undefined, [], chunks);
    const answer = engine.answer(mapped);
    expect(answer?.value).toBe('The company was founded in 2015.');
    expect(answer?.source).toBe('vector_store');
    expect(answer?.confidence).toBe(0.8);
    expect(answer?.needsReview).toBe(true);

    expect(engine.answer(unmapped)).toBeNull();
  });

  it('coerces numeric answers for number questions', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('How old are you?', ['30'])]));
    const question: NormalizedQuestion = {
      id: 'q-age',
      title: 'How old are you?',
      type: 'number',
      required: false,
      locator: { strategy: 'css', selector: '#q-age' },
    };
    expect(engine.answer(question)?.value).toBe(30);
  });

  it('returns null when no source can answer', () => {
    const engine = new NonAIAnswerEngine();
    expect(engine.answer(emailQuestion)).toBeNull();
  });
});

describe('NonAIAnswerEngine confidence reflects the match type', () => {
  const question = choiceQuestion({ id: 'q-conf' });

  it('scores exact matches at 1', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your favorite color?', ['Blue'])]));
    expect(engine.answer(question)?.confidence).toBe(1);
  });

  it('scores normalized matches at 0.92', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your FAVORITE color?', ['Blue'])]));
    expect(engine.answer(question)?.confidence).toBe(0.92);
  });

  it('scores containment matches at 0.7', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('favorite color', ['Blue'])]));
    expect(engine.answer(question)?.confidence).toBe(0.7);
  });

  it('drops confidence when constraints are violated', () => {
    const engine = new NonAIAnswerEngine(dataset([entry('What is your favorite color?', ['Blue'])]));
    const constrained = choiceQuestion({ id: 'q-conf', constraints: { pattern: '^[0-9]+$' } });
    const answer = engine.answer(constrained);
    expect(answer?.confidence).toBe(0.75);
    expect(answer?.needsReview).toBe(true);
  });
});
