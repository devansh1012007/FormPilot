import { describe, expect, it } from 'vitest';
import { AttachmentManager } from '../../src/knowledge/attachment-manager';
import { RetrievalEngine } from '../../src/knowledge/retrieval-engine';
import type { KeyValueStore } from '../../src/shared/types';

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

function createManager(sessionId: string): {
  manager: AttachmentManager;
  store: FakeKeyValueStore;
  retrieval: RetrievalEngine;
} {
  const store = new FakeKeyValueStore();
  const retrieval = new RetrievalEngine(store);
  return { manager: new AttachmentManager(store, sessionId, retrieval), store, retrieval };
}

describe('AttachmentManager', () => {
  it('attaches a text document and records its summary', async () => {
    const { manager } = createManager('s1');
    const summary = await manager.attach('notes.txt', 'cats love cardboard boxes');
    expect(summary).toEqual({ name: 'notes.txt', chunkCount: 1 });
    await expect(manager.list()).resolves.toEqual([{ name: 'notes.txt', chunkCount: 1 }]);
  });

  it('indexes attachment chunks in the session namespace', async () => {
    const { manager, store } = createManager('s1');
    await manager.attach('notes.txt', 'cats love cardboard boxes');
    const keys = await store.keys('rag/attachments/s1/');
    expect(keys).toHaveLength(1);
  });

  it('parses csv attachments before indexing', async () => {
    const { manager } = createManager('s1');
    const summary = await manager.attach('answers.csv', 'question,answer\nQ1,A1');
    expect(summary.chunkCount).toBe(1);
    const chunks = await manager.getChunks();
    expect(chunks[0].text).toBe('question | answer\nQ1 | A1');
    expect(chunks[0].source).toBe('answers.csv');
  });

  it('splits long attachments into multiple chunks', async () => {
    const { manager } = createManager('s1');
    const long = Array.from({ length: 100 }, (_, i) => `paragraph ${i} of the long document`).join('\n');
    const summary = await manager.attach('big.md', long);
    expect(summary.chunkCount).toBeGreaterThan(1);
    const chunks = await manager.getChunks();
    expect(chunks).toHaveLength(summary.chunkCount);
  });

  it('records zero-chunk summaries for undecodable attachments', async () => {
    const { manager } = createManager('s1');
    const bytes = new Uint8Array([0xff, 0xfe, 0x00]);
    const summary = await manager.attach('blob.bin', bytes.buffer as ArrayBuffer);
    expect(summary).toEqual({ name: 'blob.bin', chunkCount: 0 });
    await expect(manager.getChunks()).resolves.toEqual([]);
  });

  it('replaces the summary when attaching the same name twice', async () => {
    const { manager } = createManager('s1');
    await manager.attach('notes.txt', 'first version');
    await manager.attach('notes.txt', 'second version');
    await expect(manager.list()).resolves.toEqual([{ name: 'notes.txt', chunkCount: 1 }]);
  });

  it('removes an attachment and its chunks without touching others', async () => {
    const { manager, store } = createManager('s1');
    await manager.attach('a.txt', 'content about apples');
    await manager.attach('b.txt', 'content about bananas');
    await manager.remove('a.txt');

    await expect(manager.list()).resolves.toEqual([{ name: 'b.txt', chunkCount: 1 }]);
    const keys = await store.keys('rag/attachments/s1/');
    expect(keys).toHaveLength(1);
    const chunks = await manager.getChunks();
    expect(chunks.map((c) => c.source)).toEqual(['b.txt']);
  });

  it('reads back chunks with names filtering', async () => {
    const { manager } = createManager('s1');
    await manager.attach('a.txt', 'content about apples');
    await manager.attach('b.txt', 'content about bananas');
    const onlyA = await manager.getChunks(['a.txt']);
    expect(onlyA).toHaveLength(1);
    expect(onlyA[0]).toMatchObject({ source: 'a.txt', score: 1 });
    const all = await manager.getChunks();
    expect(all.map((c) => c.source).sort()).toEqual(['a.txt', 'b.txt']);
  });

  it('keeps attachment namespaces and indexes per session', async () => {
    const store = new FakeKeyValueStore();
    const m1 = new AttachmentManager(store, 's1', new RetrievalEngine(store));
    const m2 = new AttachmentManager(store, 's2', new RetrievalEngine(store));
    await m1.attach('a.txt', 'session one content');
    await m2.attach('b.txt', 'session two content');

    expect(await store.keys('rag/attachments/s1/')).toHaveLength(1);
    expect(await store.keys('rag/attachments/s2/')).toHaveLength(1);
    expect((await m1.list()).map((entry) => entry.name)).toEqual(['a.txt']);
    expect((await m2.list()).map((entry) => entry.name)).toEqual(['b.txt']);
    expect((await m1.getChunks()).map((c) => c.source)).toEqual(['a.txt']);
    expect((await m2.getChunks()).map((c) => c.source)).toEqual(['b.txt']);
  });
});
