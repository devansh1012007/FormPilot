import { beforeEach, describe, expect, it } from 'vitest';
import { RetrievalEngine, cosineSimilarity } from '../../src/knowledge/retrieval-engine';
import type { KeyValueStore, RetrievedChunk } from '../../src/shared/types';

class FakeKeyValueStore implements KeyValueStore {
  private readonly map = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.map.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.map.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }

  async keys(prefix?: string): Promise<string[]> {
    const all = [...this.map.keys()];
    return prefix ? all.filter((key) => key.startsWith(prefix)) : all;
  }
}

describe('cosineSimilarity', () => {
  it('returns 1 for identical vectors', () => {
    expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 10);
  });

  it('returns 0 for orthogonal vectors', () => {
    expect(cosineSimilarity([1, 0], [0, 1])).toBe(0);
  });

  it('returns 0 when either vector is zero', () => {
    expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    expect(cosineSimilarity([1, 1], [0, 0])).toBe(0);
  });

  it('scales with parallel vectors', () => {
    expect(cosineSimilarity([2, 4], [1, 2])).toBeCloseTo(1, 10);
    expect(cosineSimilarity([1, 1], [-1, -1])).toBeCloseTo(-1, 10);
  });
});

describe('RetrievalEngine', () => {
  let store: FakeKeyValueStore;
  let engine: RetrievalEngine;

  beforeEach(() => {
    store = new FakeKeyValueStore();
    engine = new RetrievalEngine(store);
  });

  it('ranks a relevant chunk above an irrelevant one with keyword search', async () => {
    await engine.indexChunks([
      { source: 'relevant.md', text: 'Alice works as an engineer at Acme Corp in Berlin' },
      { source: 'irrelevant.md', text: 'Zebra crossing patterns in urban street design' },
    ]);
    const results = await engine.search('Alice Acme engineer', 2);
    expect(results).toHaveLength(2);
    expect(results[0].source).toBe('relevant.md');
    expect(results[0].score).toBeGreaterThan(results[1].score);
  });

  it('normalizes keyword scores to 0..1', async () => {
    await engine.indexChunks([
      { source: 'relevant.md', text: 'cat cat cat' },
      { source: 'irrelevant.md', text: 'dog' },
    ]);
    const results = await engine.search('cat', 2);
    expect(results[0].source).toBe('relevant.md');
    expect(results[0].score).toBe(1);
    expect(results[1].score).toBe(0);
    for (const result of results) {
      expect(result.score).toBeGreaterThanOrEqual(0);
      expect(result.score).toBeLessThanOrEqual(1);
    }
  });

  it('returns an empty array when nothing matches', async () => {
    await engine.indexChunks([{ source: 'a.md', text: 'nothing alike' }]);
    await expect(engine.search('quantum entanglement', 5)).resolves.toEqual([]);
  });

  it('splits long texts into multiple stored chunks', async () => {
    const long = Array.from({ length: 100 }, (_, i) => `sentence ${i} about cats`).join('\n');
    await engine.indexChunks([{ source: 'cats.md', text: long }]);
    const keys = await store.keys('rag/global/');
    expect(keys.length).toBeGreaterThan(1);
    const results = await engine.search('cats', 3);
    expect(results.length).toBeGreaterThan(0);
    expect(results.every((r) => r.source === 'cats.md')).toBe(true);
  });

  it('keeps namespaces separate', async () => {
    await engine.indexChunks([{ source: 'a.md', text: 'alpha namespace content' }], 'ns-a');
    await engine.indexChunks([{ source: 'b.md', text: 'beta namespace content' }], 'ns-b');
    const onlyA = await engine.search('alpha', 5, 'ns-a');
    expect(onlyA.map((r) => r.source)).toEqual(['a.md']);
    const onlyB = await engine.search('beta', 5, 'ns-b');
    expect(onlyB.map((r) => r.source)).toEqual(['b.md']);
  });

  it('uses the global namespace by default', async () => {
    await engine.indexChunks([{ source: 'g.md', text: 'global default content' }]);
    expect((await store.keys('rag/')).every((key) => key.startsWith('rag/global/'))).toBe(true);
    const results = await engine.search('default', 5);
    expect(results.map((r) => r.source)).toEqual(['g.md']);
  });

  it('ranks by cosine similarity when an embedder is set', async () => {
    engine.setEmbedder(async (texts) =>
      texts.map((text) => (text.includes('quantum') ? [1, 0] : [0, 1])),
    );
    await engine.indexChunks([
      { source: 'physics.md', text: 'quantum entanglement basics' },
      { source: 'cooking.md', text: 'how to bake bread at home' },
    ]);
    const results = await engine.search('tell me about quantum physics', 2);
    expect(results[0]).toMatchObject({ source: 'physics.md' });
    expect(results[0].score).toBeCloseTo(1, 10);
    expect(results[1]).toMatchObject({ source: 'cooking.md' });
    expect(results[1].score).toBeCloseTo(0, 10);
  });

  it('falls back to keyword search when the embedder throws', async () => {
    engine.setEmbedder(async () => {
      throw new Error('embedding provider down');
    });
    await engine.indexChunks([
      { source: 'relevant.md', text: 'cat facts and more cat content' },
      { source: 'irrelevant.md', text: 'spreadsheet formulas' },
    ]);
    const results = await engine.search('cat', 2);
    expect(results[0].source).toBe('relevant.md');
    expect(results[0].score).toBe(1);
  });

  it('clears a namespace without touching others', async () => {
    await engine.indexChunks([{ source: 'a.md', text: 'alpha' }], 'ns-a');
    await engine.indexChunks([{ source: 'b.md', text: 'beta' }], 'ns-b');
    await engine.clearNamespace('ns-a');
    expect(await store.keys('rag/ns-a/')).toEqual([]);
    expect((await store.keys('rag/ns-b/')).length).toBe(1);
    await expect(engine.search('alpha', 5, 'ns-a')).resolves.toEqual([]);
  });

  it('delegates search to a remote adapter when one is configured', async () => {
    const calls: { embedding: number[]; k: number }[] = [];
    engine.setEmbedder(async (texts) => texts.map(() => [0.5, 0.5]));
    engine.setRemoteAdapter({
      id: 'mock',
      upsert: async () => undefined,
      search: async (queryEmbedding, k) => {
        calls.push({ embedding: queryEmbedding, k });
        return [
          { id: 'remote-1', text: 'remote chunk', score: 0.42, source: 'remote.md' },
        ];
      },
    });
    const results: RetrievedChunk[] = await engine.search('anything', 3);
    expect(calls).toEqual([{ embedding: [0.5, 0.5], k: 3 }]);
    expect(results).toEqual([{ source: 'remote.md', text: 'remote chunk', score: 0.42 }]);
  });

  it('falls back to local search when the remote adapter throws', async () => {
    engine.setEmbedder(async (texts) => texts.map(() => [1, 0]));
    engine.setRemoteAdapter({
      id: 'broken',
      upsert: async () => undefined,
      search: async () => {
        throw new Error('chroma unreachable');
      },
    });
    await engine.indexChunks([{ source: 'local.md', text: 'local keyword content' }]);
    const results = await engine.search('keyword', 5);
    expect(results[0].source).toBe('local.md');
    expect(results[0].score).toBe(1);
  });
});
