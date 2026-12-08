import { describe, expect, it } from 'vitest';
import { parseAnswerKey, parseKeyValue } from '../../src/answering';

describe('parseAnswerKey JSON', () => {
  it('parses the object shape (question -> answer) with auto detection', () => {
    const text = JSON.stringify({ 'What is your name?': 'John', 'Favorite colors': ['Red', 'Blue'] });
    const dataset = parseAnswerKey(text, 'auto', 'key.json');
    expect(dataset.format).toBe('json');
    expect(dataset.source).toBe('key.json');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]).toMatchObject({
      questionText: 'What is your name?',
      normalizedQuestionText: 'what is your name',
      answers: ['John'],
      source: 'key.json',
    });
    expect(dataset.entries[1]?.answers).toEqual(['Red', 'Blue']);
  });

  it('parses the array shape with question/q and answer/a plus options', () => {
    const text = '[{"question":"What is your name?","answer":"John","options":["Johnny"]},{"q":"Age","a":30}]';
    const dataset = parseAnswerKey(text, 'auto', 'key.json');
    expect(dataset.format).toBe('json');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.answers).toEqual(['John', 'Johnny']);
    expect(dataset.entries[1]?.questionText).toBe('Age');
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });

  it('parses the {questions: [...]} wrapper shape', () => {
    const dataset = parseAnswerKey('{"questions":[{"question":"City","answer":"Paris"}]}', 'auto', 'key.json');
    expect(dataset.entries).toHaveLength(1);
    expect(dataset.entries[0]?.questionText).toBe('City');
    expect(dataset.entries[0]?.answers).toEqual(['Paris']);
  });

  it('splits pipe-separated answer variants with the primary first', () => {
    const dataset = parseAnswerKey('{"Pick one": "A | B"}', 'auto', 'key.json');
    expect(dataset.entries[0]?.answers).toEqual(['A', 'B']);
  });
});

describe('parseAnswerKey YAML', () => {
  it('parses an array of question/answer records via auto detection', () => {
    const text = '- question: What is your name?\n  answer: John\n- question: What is your age?\n  answer: 30';
    const dataset = parseAnswerKey(text, 'auto', 'key.yaml');
    expect(dataset.format).toBe('yaml');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.answers).toEqual(['John']);
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });

  it('parses a question -> answer map', () => {
    const text = 'What is your name?: John\nWhat is your age?: 30';
    const dataset = parseAnswerKey(text, 'auto', 'key.yaml');
    expect(dataset.format).toBe('yaml');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[1]?.questionText).toBe('What is your age?');
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });
});

describe('parseAnswerKey CSV', () => {
  it('parses question/answer headers via auto detection', () => {
    const text = 'question,answer\nWhat is your name?,John\nFavorite color,Blue';
    const dataset = parseAnswerKey(text, 'auto', 'key.csv');
    expect(dataset.format).toBe('csv');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.questionText).toBe('What is your name?');
    expect(dataset.entries[0]?.answers).toEqual(['John']);
    expect(dataset.entries[1]?.answers).toEqual(['Blue']);
  });

  it('accepts Answer,Question header order', () => {
    const text = 'Answer,Question\nJohn Doe,What is your name?';
    const dataset = parseAnswerKey(text, 'csv', 'key.csv');
    expect(dataset.entries).toHaveLength(1);
    expect(dataset.entries[0]?.questionText).toBe('What is your name?');
    expect(dataset.entries[0]?.answers).toEqual(['John Doe']);
  });

  it('parses headerless two-column data', () => {
    const text = 'What is your name?,John\nFavorite color,Blue';
    const dataset = parseAnswerKey(text, 'auto', 'key.csv');
    expect(dataset.format).toBe('csv');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.answers).toEqual(['John']);
  });

  it('merges an options column into acceptable answers', () => {
    const text = 'Question,Answer,Options\nFavorite color,Blue,Light Blue|Navy';
    const dataset = parseAnswerKey(text, 'csv', 'key.csv');
    expect(dataset.entries[0]?.answers).toEqual(['Blue', 'Light Blue', 'Navy']);
  });
});

describe('parseAnswerKey Markdown', () => {
  it('parses ## headings with the following answer line (auto detection)', () => {
    const text = '## What is your name?\n\nJohn Doe\n\n## What is your age?\n\n30';
    const dataset = parseAnswerKey(text, 'auto', 'key.md');
    expect(dataset.format).toBe('markdown');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.questionText).toBe('What is your name?');
    expect(dataset.entries[0]?.answers).toEqual(['John Doe']);
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });

  it('parses bold questions and list entries', () => {
    const text = '**City:** Paris\n- Favorite color - Green\n- Favorite city - Berlin';
    const dataset = parseAnswerKey(text, 'markdown', 'key.md');
    expect(dataset.entries).toHaveLength(3);
    expect(dataset.entries[0]).toMatchObject({ questionText: 'City', answers: ['Paris'] });
    expect(dataset.entries[1]).toMatchObject({ questionText: 'Favorite color', answers: ['Green'] });
    expect(dataset.entries[2]?.answers).toEqual(['Berlin']);
  });

  it('parses plain question: answer lines', () => {
    const dataset = parseAnswerKey('Name: John\nAge: 30', 'markdown', 'key.md');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.answers).toEqual(['John']);
  });
});

describe('parseAnswerKey TXT', () => {
  it('parses Q/A transcripts per line and wins auto detection over markdown', () => {
    const text = 'Q: What is your name? A: John Doe\nQ: What is your age? A: 30';
    const dataset = parseAnswerKey(text, 'auto', 'key.txt');
    expect(dataset.format).toBe('txt');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.questionText).toBe('What is your name?');
    expect(dataset.entries[0]?.answers).toEqual(['John Doe']);
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });

  it('parses question: answer lines', () => {
    const dataset = parseAnswerKey('What is your name?: John Doe\nCity: Paris', 'txt', 'key.txt');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[1]?.questionText).toBe('City');
  });

  it('parses question - answer lines', () => {
    const dataset = parseAnswerKey('What is your name? - John Doe\nAge - 30', 'txt', 'key.txt');
    expect(dataset.entries).toHaveLength(2);
    expect(dataset.entries[0]?.answers).toEqual(['John Doe']);
    expect(dataset.entries[1]?.answers).toEqual(['30']);
  });
});

describe('parseAnswerKey error handling', () => {
  it('throws a descriptive error for unparseable input', () => {
    expect(() => parseAnswerKey('random gibberish !!! no structure', 'auto', 'bad.txt')).toThrow(/bad\.txt/);
  });

  it('throws for empty input', () => {
    expect(() => parseAnswerKey('   \n  ', 'auto', 'empty.txt')).toThrow(/empty/);
  });

  it('throws when an explicit format does not match the content', () => {
    expect(() => parseAnswerKey('definitely not json', 'json', 'broken.json')).toThrow(/json/i);
  });
});

describe('parseKeyValue (shared memory helper)', () => {
  it('parses colon, dash, list and bold forms', () => {
    const pairs = parseKeyValue('email: john@example.com\n- phone: +1 555\n**Name:** John');
    expect(pairs).toEqual([
      { key: 'email', value: 'john@example.com' },
      { key: 'phone', value: '+1 555' },
      { key: 'Name', value: 'John' },
    ]);
  });

  it('skips headings, comments and valueless lines', () => {
    expect(parseKeyValue('# heading\n\nplain line without separator')).toEqual([]);
  });
});
