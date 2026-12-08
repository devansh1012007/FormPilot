/**
 * Storage layer for the FormPilot background service worker.
 *
 * `ChromeStorageManager` adapts `chrome.storage.local` to the shared
 * `KeyValueStore` interface used everywhere else in the extension; tests and
 * non-extension contexts inject a fake `KeyValueStore` instead.
 *
 * `SessionStore` persists the active fill session under a single well-known
 * key so the orchestrator can survive service worker restarts.
 */
import type { KeyValueStore, NormalizedAnswer, NormalizedForm } from '../shared/types';
import type { SessionConfig, SessionProgress } from '../shared/messaging';

/** Storage key under which the active session snapshot is persisted. */
const SESSION_KEY = 'session/current';

/**
 * The full state of a fill session, persisted across service worker restarts.
 */
export interface PersistedSession {
  sessionId: string;
  config: SessionConfig;
  progress: SessionProgress;
  answers: Record<string, NormalizedAnswer>;
  form?: NormalizedForm;
}

/**
 * `KeyValueStore` implementation backed by `chrome.storage.local`.
 *
 * Throws a descriptive error at construction time when the `chrome.storage`
 * API is unavailable (tests and non-extension contexts should inject a fake
 * `KeyValueStore` instead of instantiating this class).
 */
export class ChromeStorageManager implements KeyValueStore {
  private readonly area: chrome.storage.LocalStorageArea;

  constructor() {
    if (typeof chrome === 'undefined' || !chrome.storage?.local) {
      throw new Error(
        'ChromeStorageManager requires chrome.storage.local, which is unavailable ' +
          'in this context; inject a fake KeyValueStore in tests',
      );
    }
    this.area = chrome.storage.local;
  }

  /** Read a single key; resolves to `undefined` when missing. */
  async get<T>(key: string): Promise<T | undefined> {
    const items = await this.area.get(key);
    return items[key] as T | undefined;
  }

  /** Write a single key/value pair. */
  async set<T>(key: string, value: T): Promise<void> {
    await this.area.set({ [key]: value });
  }

  /** Remove a single key (no-op when missing). */
  async remove(key: string): Promise<void> {
    await this.area.remove(key);
  }

  /**
   * List stored keys, optionally restricted to those starting with `prefix`.
   * Keys are returned in full (the prefix is not stripped).
   */
  async keys(prefix?: string): Promise<string[]> {
    const items = await this.area.get(null);
    const all = Object.keys(items);
    return prefix ? all.filter((key) => key.startsWith(prefix)) : all;
  }
}

/**
 * Persistence helper for the active fill session; keeps a single snapshot
 * under `session/current`.
 */
export class SessionStore {
  constructor(private readonly store: KeyValueStore) {}

  /** Persist (or overwrite) the active session snapshot. */
  async save(session: PersistedSession): Promise<void> {
    await this.store.set(SESSION_KEY, session);
  }

  /** Load the active session snapshot, or `null` when none is persisted. */
  async load(): Promise<PersistedSession | null> {
    return (await this.store.get<PersistedSession>(SESSION_KEY)) ?? null;
  }

  /** Drop the persisted session snapshot. */
  async clear(): Promise<void> {
    await this.store.remove(SESSION_KEY);
  }
}
