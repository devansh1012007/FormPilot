import { describe, expect, it } from 'vitest';
import { LocalVectorAdapter } from '../../src/knowledge/vector-adapters/local-store';
import { cosineSimilarity } from '../../src/knowledge/retrieval-engine';

describe('LocalVectorAdapter', () => {
  it('uses the local adapter id', () => {
    expect(new LocalVectorAdapter().id).toBe('local');
  });

  it('returns the nearest chunk by cosine similarity', async () => {
    const adapter = new LocalVectorAdapter();
    await adapter.upsert([
      { id: 'alpha', text: 'alpha text', embedding: [1, 0], metadata: { source: 'doc-a.md' } },
      { id: 'beta', text: 'beta text', embedding: [0, 1], metadata: { source: 'doc-b.md' } },
    ]);
    const matches = await adapter.search([1, 0], 1);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({
      id: 'alpha',
      text: 'alpha text',
      score: 1,
      source: 'doc-a.md',
    });
  });

  it('returns multiple matches sorted by descending score', async () => {
    const adapter = new LocalVectorAdapter();
    await adapter.upsert([
      { id: 'a', text: 'a', embedding: [1, 0] },
      { id: 'b', text: 'b', embedding: [0.9, 0.1] },
      { id: 'c', text: 'c', embedding: [0, 1] },
    ]);
    const matches = await adapter.search([1, 0], 3);
    expect(matches.map((m) => m.id)).toEqual(['a', 'b', 'c']);
    expect(matches[0].score).toBeGreaterThan(matches[1].score);
    expect(matches[1].score).toBeGreaterThan(matches[2].score);
  });

  it('preserves scores consistent with cosineSimilarity', async () => {
    const adapter = new LocalVectorAdapter();
    await adapter.upsert([{ id: 'x', text: 'x text', embedding: [3, 4] }]);
    const [match] = await adapter.search([4, 3], 1);
    expect(match.score).toBeCloseTo(cosineSimilarity([4, 3], [3, 4]), 12);
  });

  it('replaces chunks with the same id on upsert', async () => {
    const adapter = new LocalVectorAdapter();
    await adapter.upsert([{ id: 'x', text: 'old', embedding: [1, 0] }]);
    await adapter.upsert([{ id: 'x', text: 'new', embedding: [0, 1] }]);
    const matches = await adapter.search([0, 1], 5);
    expect(matches).toHaveLength(1);
    expect(matches[0]).toMatchObject({ id: 'x', text: 'new', score: 1 });
  });

  it('honors the k limit', async () => {
    const adapter = new LocalVectorAdapter();
    await adapter.upsert([
      { id: 'a', text: 'a', embedding: [1, 0] },
      { id: 'b', text: 'b', embedding: [1, 0] },
      { id: 'c', text: 'c', embedding: [1, 0] },
    ]);
    await expect(adapter.search([1, 0], 2)).resolves.toHaveLength(2);
    await expect(adapter.search([1, 0], 0)).resolves.toEqual([]);
  });

  it('accepts initial chunks in the constructor', async () => {
    const adapter = new LocalVectorAdapter([
      { id: 'seed', text: 'seed text', embedding: [1, 1], metadata: { source: 'seed.md' } },
    ]);
    const matches = await adapter.search([1, 1], 1);
    expect(matches[0]).toMatchObject({ id: 'seed', source: 'seed.md', score: 1 });
  });

  it('omits source when the chunk metadata has none', async () => {
    const adapter = new LocalVectorAdapter([{ id: 'anon', text: 'anon', embedding: [1] }]);
    const [match] = await adapter.search([1], 1);
    expect(match.source).toBeUndefined();
  });

  it('returns no matches for empty storage', async () => {
    const adapter = new LocalVectorAdapter();
    await expect(adapter.search([1, 0], 5)).resolves.toEqual([]);
  });
});
