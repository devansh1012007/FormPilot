import { describe, expect, it } from 'vitest';
import { chunkText, normalizeText, similarity, withRetry, withTimeout } from '../../src/shared/utils';

describe('normalizeText', () => {
  it('lowercases and strips punctuation', () => {
    expect(normalizeText('  What is Your *Name*? ')).toBe('what is your name');
  });
});

describe('similarity', () => {
  it('returns 1 for identical strings', () => {
    expect(similarity('What is your name', 'What is your name')).toBe(1);
  });
  it('returns low score for unrelated strings', () => {
    expect(similarity('favorite color', 'current salary')).toBeLessThan(0.4);
  });
  it('scores reordered words partially', () => {
    const score = similarity('your name what is', 'what is your name');
    expect(score).toBeGreaterThan(0.5);
  });
});

describe('chunkText', () => {
  it('keeps short text as a single chunk', () => {
    expect(chunkText('hello world')).toEqual(['hello world']);
  });
  it('splits long text with overlap', () => {
    const text = Array.from({ length: 300 }, (_, i) => `line ${i}`).join('\n');
    const chunks = chunkText(text, 500, 100);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks[0].length).toBeGreaterThan(0);
  });
});

describe('withTimeout', () => {
  it('resolves when fast enough', async () => {
    await expect(withTimeout(Promise.resolve(42), 100)).resolves.toBe(42);
  });
  it('rejects on timeout', async () => {
    await expect(withTimeout(new Promise(() => undefined), 20)).rejects.toThrow(/timed out/);
  });
});

describe('withRetry', () => {
  it('retries until success', async () => {
    let calls = 0;
    const result = await withRetry(
      async () => {
        calls++;
        if (calls < 3) throw new Error('fail');
        return 'ok';
      },
      { retries: 3, delayMs: 1 },
    );
    expect(result).toBe('ok');
    expect(calls).toBe(3);
  });
});
