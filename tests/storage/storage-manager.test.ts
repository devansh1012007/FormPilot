import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyValueStore } from '../../src/shared/types';
import {
  ChromeStorageManager,
  SessionStore,
  type PersistedSession,
} from '../../src/storage/storage-manager';

/** In-memory KeyValueStore used to test SessionStore in isolation. */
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

/** Stub chrome.storage.local over a backing map, per the chrome API contract. */
function stubChromeStorage(): Map<string, unknown> {
  const backing = new Map<string, unknown>();
  const local = {
    get: async (keys?: string | string[] | null) => {
      if (keys === null || keys === undefined) {
        return Object.fromEntries(backing);
      }
      const wanted = Array.isArray(keys) ? keys : [keys];
      const out: Record<string, unknown> = {};
      for (const key of wanted) {
        if (backing.has(key)) out[key] = backing.get(key);
      }
      return out;
    },
    set: async (items: Record<string, unknown>) => {
      for (const [key, value] of Object.entries(items)) backing.set(key, value);
    },
    remove: async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys]) backing.delete(key);
    },
  };
  vi.stubGlobal('chrome', { storage: { local } });
  return backing;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('SessionStore', () => {
  const session: PersistedSession = {
    sessionId: 'session_1',
    config: {
      executionMode: 'hybrid',
      sources: {
        answerKey: true,
        memory: true,
        vectorStore: false,
        attachments: true,
        generalKnowledge: false,
      },
      prompt: { tone: 'formal' },
      navigation: {
        autoNext: true,
        autoPrevious: 'disabled',
        stopOnUnresolved: true,
        waitForDynamicSections: false,
      },
      submission: { mode: 'manual', reviewBeforeSubmit: true, requireAllAnswered: true },
      confidenceThreshold: 0.7,
      memoryFiles: ['profile.md'],
    },
    progress: {
      sessionId: 'session_1',
      state: 'running',
      sectionIndex: 0,
      totalQuestions: 3,
      answeredCount: 1,
      failedCount: 0,
    },
    answers: {
      q1: {
        questionId: 'q1',
        questionTitle: 'Full name',
        value: 'Alice Example',
        source: 'memory',
        sourceRef: 'profile.md',
        confidence: 0.9,
      },
    },
  };

  it('returns null before anything is saved', async () => {
    const store = new SessionStore(new FakeKeyValueStore());
    await expect(store.load()).resolves.toBeNull();
  });

  it('saves and loads a session roundtrip', async () => {
    const store = new SessionStore(new FakeKeyValueStore());
    await store.save(session);
    const loaded = await store.load();
    expect(loaded).toEqual(session);
    expect(loaded?.config.executionMode).toBe('hybrid');
    expect(loaded?.answers.q1.value).toBe('Alice Example');
  });

  it('overwrites the previous session on save', async () => {
    const store = new SessionStore(new FakeKeyValueStore());
    await store.save(session);
    await store.save({ ...session, sessionId: 'session_2' });
    const loaded = await store.load();
    expect(loaded?.sessionId).toBe('session_2');
  });

  it('clears the persisted session', async () => {
    const store = new SessionStore(new FakeKeyValueStore());
    await store.save(session);
    await store.clear();
    await expect(store.load()).resolves.toBeNull();
  });

  it('persists under the session/current key', async () => {
    const fake = new FakeKeyValueStore();
    const store = new SessionStore(fake);
    await store.save(session);
    expect(await fake.keys()).toEqual(['session/current']);
  });
});

describe('ChromeStorageManager', () => {
  it('throws a descriptive error when chrome is unavailable', () => {
    expect(() => new ChromeStorageManager()).toThrow(/chrome\.storage\.local/);
  });

  it('gets and sets values through chrome.storage.local', async () => {
    const backing = stubChromeStorage();
    const manager = new ChromeStorageManager();
    await manager.set('profile/name', 'Alice');
    expect(backing.get('profile/name')).toBe('Alice');
    await expect(manager.get('profile/name')).resolves.toBe('Alice');
  });

  it('resolves undefined for missing keys', async () => {
    stubChromeStorage();
    const manager = new ChromeStorageManager();
    await expect(manager.get('missing')).resolves.toBeUndefined();
  });

  it('removes keys', async () => {
    const backing = stubChromeStorage();
    const manager = new ChromeStorageManager();
    await manager.set('gone', 'soon');
    await manager.remove('gone');
    expect(backing.has('gone')).toBe(false);
    await expect(manager.get('gone')).resolves.toBeUndefined();
  });

  it('lists all keys when no prefix is given', async () => {
    stubChromeStorage();
    const manager = new ChromeStorageManager();
    await manager.set('memory/profile.md', 'a');
    await manager.set('rag/global/x', 'b');
    await manager.set('session/current', 'c');
    expect((await manager.keys()).sort()).toEqual([
      'memory/profile.md',
      'rag/global/x',
      'session/current',
    ]);
  });

  it('filters keys by prefix and returns full keys', async () => {
    stubChromeStorage();
    const manager = new ChromeStorageManager();
    await manager.set('memory/profile.md', 'a');
    await manager.set('memory/preferences.md', 'b');
    await manager.set('rag/global/x', 'c');
    const keys = (await manager.keys('memory/')).sort();
    expect(keys).toEqual(['memory/preferences.md', 'memory/profile.md']);
  });

  it('returns an empty list for a non-matching prefix', async () => {
    stubChromeStorage();
    const manager = new ChromeStorageManager();
    await manager.set('memory/profile.md', 'a');
    await expect(manager.keys('nothing/')).resolves.toEqual([]);
  });
});
