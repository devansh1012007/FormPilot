/**
 * FormPilot background service worker (MV3).
 *
 * This is the ONLY file in the background layer that touches chrome.* APIs.
 * Everything else (session orchestration, navigation, submission, storage)
 * is dependency-injected and unit-testable. The entire chrome wiring —
 * including ChromeStorageManager construction, which requires
 * chrome.storage.local — is guarded by `typeof chrome !== 'undefined'` so
 * importing this module in Vitest does not explode.
 */
import { parseAnswerKey } from '../answering';
import { MarkdownMemory } from '../knowledge';
import { ProviderRegistry } from '../providers';
import { ChromeStorageManager, SessionStore } from '../storage/storage-manager';
import type { PersistedSession } from '../storage/storage-manager';
import { SessionManager } from './session-manager';
import type {
  AnswerKeyFormat,
  AnswerKeySummary,
  ExtensionMessage,
  SessionConfig,
} from '../shared/messaging';
import type { AnswerDataset, AttentionNotice, KeyValueStore } from '../shared/types';

/** Stored answer-key entry shape (layout owned by the background layer). */
interface StoredAnswerKey {
  name: string;
  format: AnswerKeyFormat;
  dataset: AnswerDataset;
}

/** Content-script bundle injected when no content script answers PING. */
const CONTENT_SCRIPT_FILE = 'content/content-entry.js';

/** Prefix of the answer-key storage layout. */
const ANSWER_KEY_PREFIX = 'answerKeys/';

/**
 * Best-effort cold-start recovery helper (chrome-free and exported for
 * tests): read the persisted session and return it only when it was
 * interrupted mid-run. The service worker never auto-resumes; the panel
 * drives RESUME_SESSION.
 */
export async function loadRecoverableSession(
  kvStore: KeyValueStore,
): Promise<PersistedSession | undefined> {
  try {
    const session = await new SessionStore(kvStore).load();
    if (!session || !session.config || !session.progress) return undefined;
    const state = session.progress.state;
    if (state === 'running' || state === 'paused' || state === 'detecting' || state === 'submitting') {
      return session;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// chrome wiring (everything below requires the extension runtime)
// ---------------------------------------------------------------------------

if (typeof chrome !== 'undefined') {
  // Real chrome.storage-backed store: only instantiated here, never inside
  // the session manager (which receives a KeyValueStore via constructor
  // injection and stays unit-testable without chrome).
  const store = new ChromeStorageManager();
  const providerRegistry = new ProviderRegistry(store);

  /** Active sessions keyed by tab id. */
  const sessions = new Map<number, SessionManager>();

  /** Internal flag: interrupted session found at service-worker cold start. */
  let recoverableSession: PersistedSession | undefined;

  /** Deliver a message to a tab's content script; resolves with its reply. */
  function sendToTab<T = unknown>(tabId: number, message: unknown): Promise<T> {
    return chrome.tabs.sendMessage(tabId, message) as unknown as Promise<T>;
  }

  /** Broadcast a message to the extension pages (side panel). Never throws. */
  function broadcast(message: ExtensionMessage): void {
    void Promise.resolve(chrome.runtime.sendMessage(message)).catch(() => undefined);
  }

  /** Resolve the active tab id of the current window, if any. */
  async function getActiveTabId(): Promise<number | undefined> {
    const tabs = (await chrome.tabs.query({
      active: true,
      currentWindow: true,
    })) as unknown as chrome.tabs.Tab[];
    return tabs[0]?.id;
  }

  /**
   * Make sure the tab runs our content script: ping it first, and inject the
   * bundle via chrome.scripting when nobody answers.
   */
  async function ensureContentScript(tabId: number): Promise<void> {
    try {
      await sendToTab(tabId, { type: 'PING' });
    } catch {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: [CONTENT_SCRIPT_FILE],
      });
    }
  }

  /** Build a SessionManager wired to a tab with the real chrome dependencies. */
  function createSessionManager(tabId: number): SessionManager {
    return new SessionManager({
      tabId,
      sendTab: <T>(message: unknown) => sendToTab<T>(tabId, message),
      broadcast,
      store,
      providerRegistry,
    });
  }

  /** Route a control message to the active tab's session manager, if any. */
  async function activeManager(): Promise<SessionManager | undefined> {
    const tabId = await getActiveTabId();
    return tabId === undefined ? undefined : sessions.get(tabId);
  }

  /** Central message handler for messages arriving from the side panel. */
  async function handle(message: ExtensionMessage, senderTabId?: number): Promise<unknown> {
    switch (message.type) {
      case 'PING':
        return { ok: true, platform: 'background' };

      case 'ATTENTION_REQUIRED': {
        const notice: AttentionNotice = message.payload;
        if (senderTabId !== undefined) {
          // Stop at the next question boundary until the applicant handles the gate.
          sessions.get(senderTabId)?.pause();
        }
        const previous = await store.get<AttentionNotice>('attention/last');
        if (previous?.id === notice.id && Date.now() - previous.createdAt < 60_000) {
          return { ok: true, duplicate: true };
        }
        await store.set('attention/last', notice);
        await chrome.action.setBadgeText({ text: '!' });
        await chrome.action.setBadgeBackgroundColor({ color: '#B45309' });
        if (chrome.notifications?.create) {
          await chrome.notifications.create('formpilot-attention', {
            type: 'basic',
            iconUrl: chrome.runtime.getURL('icons/icon128.png'),
            title: notice.title,
            message: notice.message,
            priority: 2,
          });
        }
        broadcast({ type: 'ATTENTION_EVENT', payload: notice });
        return { ok: true };
      }

      case 'GET_ATTENTION_NOTICE': {
        return { ok: true, notice: await store.get<AttentionNotice>('attention/last') };
      }

      case 'CLEAR_ATTENTION_NOTICE': {
        const previous = await store.get<AttentionNotice>('attention/last');
        await store.remove('attention/last');
        await chrome.action.setBadgeText({ text: '' });
        if (previous && chrome.notifications?.clear) {
          await chrome.notifications.clear('formpilot-attention');
        }
        return { ok: true };
      }

      case 'DETECT_FORM': {
        const tabId = await getActiveTabId();
        if (tabId === undefined) return { ok: false, error: 'no active tab' };
        try {
          await ensureContentScript(tabId);
          return await sendToTab(tabId, { type: 'DETECT_FORM' });
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) };
        }
      }

      case 'START_SESSION': {
        const config: SessionConfig = message.payload;
        const tabId = await getActiveTabId();
        if (tabId === undefined) return { ok: false, error: 'no active tab' };
        const manager = createSessionManager(tabId);
        sessions.set(tabId, manager);
        await manager.start(config);
        return { ok: true };
      }

      case 'PAUSE_SESSION': {
        (await activeManager())?.pause();
        return { ok: true };
      }

      case 'RESUME_SESSION': {
        const manager = await activeManager();
        if (manager) {
          manager.resume();
          return { ok: true };
        }
        // Cold-start recovery: rebuild lazily with the stored config and
        // re-run against the live page (best effort).
        const saved = recoverableSession ?? (await loadRecoverableSession(store));
        const tabId = await getActiveTabId();
        if (!saved?.config || tabId === undefined) {
          return { ok: false, error: 'no session to resume' };
        }
        const restored = createSessionManager(tabId);
        sessions.set(tabId, restored);
        await restored.start(saved.config);
        return { ok: true };
      }

      case 'STOP_SESSION': {
        // Prefer the tab associated with the side-panel message. This keeps
        // Stop attached to the session that opened the panel even if the
        // browser's active-tab query changes during a long-running session.
        const senderManager = senderTabId !== undefined ? sessions.get(senderTabId) : undefined;
        (senderManager ?? (await activeManager()))?.stop();
        return { ok: true };
      }

      case 'GET_SESSION_PROGRESS': {
        const manager = await activeManager();
        return { ok: true, progress: manager?.getProgress() };
      }

      case 'REANSWER_QUESTION': {
        const manager = await activeManager();
        if (!manager) return { ok: false, error: 'no active session' };
        await manager.retry(message.payload.questionId, message.payload.manualValue);
        return { ok: true };
      }

      case 'SAVE_ANSWER_KEY': {
        const { name, text, format } = message.payload;
        const dataset = parseAnswerKey(text, format, name);
        await store.set(`${ANSWER_KEY_PREFIX}${name}`, { name, format, dataset });
        return { ok: true, entryCount: dataset.entries.length };
      }

      case 'GET_ANSWER_KEYS': {
        const keys = await store.keys(ANSWER_KEY_PREFIX);
        const summaries: AnswerKeySummary[] = [];
        for (const key of keys) {
          const entry = await store.get<StoredAnswerKey>(key);
          if (!entry) continue;
          summaries.push({
            name: entry.name,
            entryCount: entry.dataset?.entries?.length ?? 0,
            format: entry.format,
          });
        }
        return { ok: true, keys: summaries };
      }

      case 'DELETE_ANSWER_KEY': {
        await store.remove(`${ANSWER_KEY_PREFIX}${message.payload.name}`);
        return { ok: true };
      }

      case 'SAVE_PROVIDER_CONFIG': {
        await providerRegistry.saveConfig(message.payload);
        return { ok: true };
      }

      case 'GET_PROVIDER_CONFIGS': {
        return { ok: true, configs: await providerRegistry.listConfigs() };
      }

      case 'TEST_PROVIDER': {
        try {
          return await providerRegistry.testProvider(message.payload);
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : String(error),
          };
        }
      }

      default:
        return { ok: false, error: 'unknown message type' };
    }
  }

  // Cold start: look for an interrupted session (never auto-resume).
  void loadRecoverableSession(store)
    .then((session) => {
      recoverableSession = session;
    })
    .catch(() => undefined);

  chrome.runtime.onInstalled.addListener(() => {
    void Promise.resolve(chrome.sidePanel?.setPanelBehavior({ openPanelOnActionClick: true })).catch(
      () => undefined,
    );
    void Promise.resolve(new MarkdownMemory(store).ensureDefaults()).catch(() => undefined);
  });

  chrome.runtime.onMessage.addListener(
    (message: unknown, sender: chrome.runtime.MessageSender, sendResponse: (response?: unknown) => void) => {
      handle(message as ExtensionMessage, sender.tab?.id)
        .then((response) => sendResponse(response))
        .catch((error: unknown) =>
          sendResponse({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          }),
        );
      return true; // keep the message channel open for the async reply
    },
  );
}
