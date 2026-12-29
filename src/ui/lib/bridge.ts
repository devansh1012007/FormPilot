/**
 * UI bridge to the extension runtime and to persistent storage.
 *
 * Components never touch `chrome` directly: every message goes through
 * `sendMessage` (which never rejects) and every persistence operation goes
 * through `panelStorage` (which degrades to a no-op when the storage layer
 * is unavailable, e.g. in plain jsdom tests).
 */
import {
  sendBackgroundMessage,
  subscribeToRuntimeMessages,
  type AnswerKeySummary,
  type ExtensionMessage,
  type SessionProgress,
} from '../../shared/messaging';
import type {
  DetectionResult,
  FormState,
  KeyValueStore,
  NormalizedForm,
  ProviderCapabilities,
  ProviderConfig,
} from '../../shared/types';
import { ChromeStorageManager } from '../../storage/storage-manager';

// ---------------------------------------------------------------------------
// Loose reply shapes
//
// The background service worker answers with plain objects; these interfaces
// describe the subset of the reply the panel cares about. `ok` is always
// present, everything else is optional so a partially-implemented background
// can never crash the UI.
// ---------------------------------------------------------------------------

/** Generic reply with no payload beyond success/error. */
export interface SimpleReply {
  ok: boolean;
  error?: string;
}

/** Reply to DETECT_FORM. */
export interface DetectionReply {
  ok: boolean;
  detection?: DetectionResult;
  form?: NormalizedForm;
  error?: string;
}

/** Reply to TEST_PROVIDER. */
export interface ProviderTestReply {
  ok: boolean;
  message: string;
  capabilities?: ProviderCapabilities;
}

/** Reply to GET_PROVIDER_CONFIGS. */
export interface ProviderConfigsReply {
  ok: boolean;
  configs?: ProviderConfig[];
}

/** Reply to GET_ANSWER_KEYS. */
export interface AnswerKeysReply {
  ok: boolean;
  keys?: AnswerKeySummary[];
}

/** Reply to GET_SESSION_PROGRESS. */
export interface SessionProgressReply {
  ok: boolean;
  progress?: SessionProgress;
}

/** Reply to GET_FORM_STATE. */
export interface FormStateReply {
  ok: boolean;
  state?: FormState;
}

// ---------------------------------------------------------------------------
// Messaging
// ---------------------------------------------------------------------------

/**
 * Send a message to the background service worker and resolve with its reply.
 * Failures (including an unavailable runtime, e.g. in tests) are resolved
 * into `{ ok: false, error }` so components never see a rejection.
 */
export async function sendMessage<T = SimpleReply>(message: ExtensionMessage): Promise<T> {
  try {
    return await sendBackgroundMessage<T>(message);
  } catch (error) {
    const failure = {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
    return failure as T;
  }
}

/**
 * Subscribe to runtime messages. The handler receives only the message; the
 * sendResponse plumbing of the raw runtime listener is ignored. Returns an
 * unsubscribe function (a no-op when the runtime is unavailable).
 */
export function subscribe(handler: (message: ExtensionMessage) => void): () => void {
  return subscribeToRuntimeMessages((message) => {
    handler(message);
    return undefined;
  });
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** Storage key under which the panel persists the session settings draft. */
export const SETTINGS_STORAGE_KEY = 'settings/session';

/** Prefix for user memory files managed by the memory editor. */
export const MEMORY_KEY_PREFIX = 'memory/';

/** Event dispatched after memory files are created, imported, edited or deleted. */
export const MEMORY_FILES_CHANGED_EVENT = 'formpilot:memory-files-changed';

let storeInstance: KeyValueStore | null | undefined;

/**
 * Lazily create the ChromeStorageManager singleton. Returns null when the
 * extension storage layer is unavailable (the manager constructor throws
 * without a chrome runtime). Never throws.
 */
export function getStore(): KeyValueStore | null {
  if (storeInstance !== undefined) {
    return storeInstance;
  }
  if (typeof chrome === 'undefined') {
    storeInstance = null;
    return storeInstance;
  }
  try {
    storeInstance = new ChromeStorageManager();
  } catch {
    storeInstance = null;
  }
  return storeInstance;
}

/**
 * Persistence facade for the panel. Delegates to the lazy ChromeStorageManager
 * singleton and degrades to a no-op store when chrome.storage is unavailable,
 * so components can call it unconditionally.
 */
export const panelStorage: KeyValueStore = {
  get<T>(key: string): Promise<T | undefined> {
    const store = getStore();
    return store ? store.get<T>(key) : Promise.resolve(undefined);
  },
  set<T>(key: string, value: T): Promise<void> {
    const store = getStore();
    return store ? store.set<T>(key, value) : Promise.resolve();
  },
  remove(key: string): Promise<void> {
    const store = getStore();
    return store ? store.remove(key) : Promise.resolve();
  },
  keys(prefix?: string): Promise<string[]> {
    const store = getStore();
    return store ? store.keys(prefix) : Promise.resolve([]);
  },
};

// ---------------------------------------------------------------------------
// Memory file helpers
// ---------------------------------------------------------------------------

/**
 * Convert a storage key ('memory/profile.md') to a display file name
 * ('profile.md'). Keys without the prefix are returned unchanged.
 */
export function memoryKeyToName(key: string): string {
  return key.startsWith(MEMORY_KEY_PREFIX) ? key.slice(MEMORY_KEY_PREFIX.length) : key;
}

/** Convert a display file name ('profile.md') to its storage key. */
export function memoryNameToKey(name: string): string {
  return `${MEMORY_KEY_PREFIX}${name}`;
}

/** List the names of stored memory files (in storage-key order). */
export async function listMemoryFileNames(): Promise<string[]> {
  const keys = await panelStorage.keys(MEMORY_KEY_PREFIX);
  return keys.map(memoryKeyToName);
}

/** Read the content of a memory file; resolves to null when it does not exist. */
export async function readMemoryFile(name: string): Promise<string | null> {
  const value = await panelStorage.get<string>(memoryNameToKey(name));
  return typeof value === 'string' ? value : null;
}

/** Write the content of a memory file. */
export async function writeMemoryFile(name: string, content: string): Promise<void> {
  await panelStorage.set(memoryNameToKey(name), content);
}

/** Delete a memory file. */
export async function deleteMemoryFile(name: string): Promise<void> {
  await panelStorage.remove(memoryNameToKey(name));
}
