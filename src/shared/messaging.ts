/**
 * Message protocol between the side panel UI, the background service worker
 * and content scripts, plus the session configuration model shared by all of
 * them.
 */
import type { LogEntry } from './logging';
import type {
  DetectionResult,
  FillResult,
  FormState,
  NavigationResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  ProviderCapabilities,
  ProviderConfig,
  SubmissionResult,
  ValidationResult,
  AttentionNotice,
} from './types';

// ---------------------------------------------------------------------------
// Session configuration
// ---------------------------------------------------------------------------

export interface PromptConfig {
  global?: string;
  perForm?: string;
  perSection?: string;
  perQuestion?: Record<string, string>;
  formatting?: string;
  language?: string;
  tone?: string;
  answerLength?: 'concise' | 'normal' | 'detailed';
  sourcePriority?: string[];
  fallbackBehavior?: 'skip' | 'ai' | 'ask_user';
}

export interface AnswerSourcesConfig {
  answerKey: boolean;
  memory: boolean;
  vectorStore: boolean;
  attachments: boolean;
  generalKnowledge: boolean;
}

export interface NavigationConfig {
  autoNext: boolean;
  autoPrevious: 'disabled' | 'back_and_forth';
  stopOnUnresolved: boolean;
  waitForDynamicSections: boolean;
}

export interface SubmissionConfig {
  mode: 'manual' | 'automatic';
  reviewBeforeSubmit: boolean;
  requireAllAnswered: boolean;
}

export interface JobApplicationConfig {
  enabled: boolean;
  autoSelectResume: boolean;
  requireManualReview: boolean;
}

export interface SessionConfig {
  executionMode: 'non-ai' | 'ai' | 'hybrid';
  jobApplication?: JobApplicationConfig;
  sources: AnswerSourcesConfig;
  providerId?: string;
  model?: string;
  prompt: PromptConfig;
  navigation: NavigationConfig;
  submission: SubmissionConfig;
  /** Minimum confidence to auto-accept an answer (below => marked for review). */
  confidenceThreshold: number;
  memoryFiles: string[];
}

export type SessionState =
  | 'idle'
  | 'detecting'
  | 'running'
  | 'paused'
  | 'awaiting_review'
  | 'submitting'
  | 'done'
  | 'error';

export interface SessionProgress {
  sessionId: string;
  state: SessionState;
  sectionIndex?: number;
  totalQuestions: number;
  answeredCount: number;
  failedCount: number;
  currentQuestionId?: string;
  message?: string;
  selectedResumeProfile?: { id: string; name: string; confidence: number; rationale: string };
}

export type AnswerKeyFormat = 'auto' | 'json' | 'markdown' | 'yaml' | 'csv' | 'txt';

export interface AnswerKeySummary {
  name: string;
  entryCount: number;
  format: AnswerKeyFormat;
}

// ---------------------------------------------------------------------------
// Message union
// ---------------------------------------------------------------------------

export type ExtensionMessage =
  // lifecycle / readiness
  | { type: 'PING' }
  // detection and extraction (background <-> content)
  | { type: 'DETECT_FORM' }
  | { type: 'GET_PAGE_CONTEXT' }
  | { type: 'DETECTION_RESULT'; payload: DetectionResult & { form?: NormalizedForm } }
  | { type: 'ATTENTION_REQUIRED'; payload: AttentionNotice }
  | { type: 'ATTENTION_EVENT'; payload: AttentionNotice }
  | { type: 'GET_ATTENTION_NOTICE' }
  | { type: 'CLEAR_ATTENTION_NOTICE' }
  | { type: 'EXTRACT_FORM' }
  | { type: 'FORM_EXTRACTED'; payload: NormalizedForm }
  | { type: 'GET_FORM_STATE' }
  | { type: 'FORM_STATE'; payload: FormState }
  | { type: 'VALIDATE_FIELD'; payload: { questionId: string } }
  | { type: 'VALIDATION_RESULT'; payload: ValidationResult }
  // session control (panel -> background)
  | { type: 'START_SESSION'; payload: SessionConfig }
  | { type: 'PAUSE_SESSION' }
  | { type: 'RESUME_SESSION' }
  | { type: 'STOP_SESSION' }
  | { type: 'GET_SESSION_PROGRESS' }
  | { type: 'REANSWER_QUESTION'; payload: { questionId: string; manualValue?: string } }
  // session broadcasts (background -> panel)
  | { type: 'SESSION_UPDATE'; payload: SessionProgress }
  | { type: 'SESSION_ENDED'; payload: SessionProgress }
  | { type: 'QUESTION_UPDATE'; payload: { question: NormalizedQuestion; answer?: NormalizedAnswer; status: 'pending' | 'answered' | 'failed' | 'review' | 'manual' } }
  // field interaction (background <-> content)
  | { type: 'FILL_FIELD'; payload: { questionId: string; answer: NormalizedAnswer } }
  | { type: 'FILL_RESULT'; payload: FillResult }
  | { type: 'NAVIGATE'; payload: { direction: 'next' | 'previous' } }
  | { type: 'NAVIGATION_RESULT'; payload: NavigationResult }
  | { type: 'SUBMIT_FORM' }
  | { type: 'SUBMISSION_RESULT'; payload: SubmissionResult }
  // answer keys (panel -> background)
  | { type: 'SAVE_ANSWER_KEY'; payload: { name: string; text: string; format: AnswerKeyFormat } }
  | { type: 'GET_ANSWER_KEYS' }
  | { type: 'ANSWER_KEYS_LIST'; payload: AnswerKeySummary[] }
  | { type: 'DELETE_ANSWER_KEY'; payload: { name: string } }
  // providers (panel -> background)
  | { type: 'SAVE_PROVIDER_CONFIG'; payload: ProviderConfig }
  | { type: 'GET_PROVIDER_CONFIGS' }
  | { type: 'PROVIDER_CONFIGS'; payload: ProviderConfig[] }
  | { type: 'TEST_PROVIDER'; payload: ProviderConfig }
  | { type: 'PROVIDER_TEST_RESULT'; payload: { ok: boolean; message: string; capabilities?: ProviderCapabilities } }
  // misc
  | { type: 'OPEN_SIDE_PANEL' }
  | { type: 'LOG_ENTRY'; payload: LogEntry };

// ---------------------------------------------------------------------------
// Typed send helpers (no-throw outside the extension runtime)
// ---------------------------------------------------------------------------

/** Send a message to the background service worker. Throws when unavailable. */
export async function sendBackgroundMessage<T = unknown>(message: ExtensionMessage): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.runtime?.sendMessage) {
    throw new Error('chrome.runtime is unavailable');
  }
  return chrome.runtime.sendMessage(message) as unknown as Promise<T>;
}

/** Send a message to a specific tab's content script. */
export async function sendTabMessage<T = unknown>(tabId: number, message: ExtensionMessage): Promise<T> {
  if (typeof chrome === 'undefined' || !chrome.tabs?.sendMessage) {
    throw new Error('chrome.tabs is unavailable');
  }
  return chrome.tabs.sendMessage(tabId, message) as unknown as Promise<T>;
}

/** Subscribe to runtime messages; returns an unsubscribe function. */
export function subscribeToRuntimeMessages(
  handler: (message: ExtensionMessage, sender: unknown, sendResponse: (response?: unknown) => void) => boolean | void,
): () => void {
  if (typeof chrome === 'undefined' || !chrome.runtime?.onMessage) {
    return () => undefined;
  }
  const listener = (
    message: unknown,
    sender: unknown,
    sendResponse: (response?: unknown) => void,
  ) => handler(message as ExtensionMessage, sender, sendResponse);
  chrome.runtime.onMessage.addListener(listener);
  return () => chrome.runtime.onMessage.removeListener(listener);
}
