/**
 * Content script bootstrap: wires the extension message protocol to the
 * adapter registry and the generic form engine. Registered as the MV3
 * content script entry (built as a single-file IIFE bundle).
 */
import { createDefaultRegistry } from '../adapters';
import type { AdapterRegistry, FormAdapter } from '../adapters';
import type {
  BrowserContext,
  DetectionResult,
  FillResult,
  FormState,
  NavigationResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  SubmissionResult,
  ValidationResult,
} from '../shared/types';
import { findSubmitButton } from './dom-scanner';
import { extractPageContext } from './page-context';
import { detectAttention } from './attention-detector';

/** Shape of the messages this content script understands. */
interface IncomingMessage {
  type: string;
  payload?: {
    questionId?: string;
    answer?: NormalizedAnswer;
    direction?: 'next' | 'previous';
  };
}

/** Plain-object reply format used on the content script message channel. */
export interface ContentReply {
  ok: boolean;
  /** Present on PING: marks the replying context. */
  platform?: 'content';
  /** Present on DETECT_FORM. */
  detection?: DetectionResult;
  /** Present on EXTRACT_FORM. */
  form?: NormalizedForm;
  /** Present on GET_FORM_STATE. */
  state?: FormState;
  /** Present on FILL_FIELD / VALIDATE_FIELD / NAVIGATE / SUBMIT_FORM. */
  result?: FillResult | ValidationResult | NavigationResult | SubmissionResult;
  pageContext?: import('../shared/types').PageContext;
  /** Present on failures. */
  error?: string;
}

/** Adapter registry with every built-in adapter registered. */
const registry: AdapterRegistry = createDefaultRegistry();

/** Adapter selected for the current page, or null before detection. */
let currentAdapter: FormAdapter | null = null;

/** Browser context used for the current adapter session. */
let lastContext: BrowserContext | null = null;

/** Last extracted normalized form (used to resolve question ids). */
let lastForm: NormalizedForm | null = null;

/**
 * Build a browser context for the active page.
 *
 * @returns The browser context.
 */
function buildContext(): BrowserContext {
  return { url: location.href, getDocument: () => document };
}

/**
 * Render an unknown error as a message string.
 *
 * @param error - The thrown value.
 * @returns The error message.
 */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Run registry detection with a defensive fallback: when the registry
 * itself throws (e.g. a registered adapter module is unavailable), each
 * healthy adapter is still detected directly so the generic engine keeps
 * working.
 *
 * @param context - Browser context of the active page.
 * @returns The best adapter and its detection, or null.
 */
async function detectBestSafe(context: BrowserContext): Promise<{ adapter: FormAdapter; detection: DetectionResult } | null> {
  try {
    return await registry.detectBest(context);
  } catch {
    const results: { adapter: FormAdapter; detection: DetectionResult }[] = [];
    for (const adapter of registry.list()) {
      if (!adapter) continue;
      try {
        const detection = await adapter.detect(context);
        if (detection.detected) results.push({ adapter, detection });
      } catch {
        // Skip unhealthy adapters entirely.
      }
    }
    results.sort((a, b) => b.detection.confidence - a.detection.confidence);
    return results[0] ?? null;
  }
}

/**
 * Make sure an adapter (and its context) is selected, detecting the page
 * first when needed.
 *
 * @returns True when an adapter is available.
 */
async function ensureAdapter(): Promise<boolean> {
  if (currentAdapter && lastContext) return true;
  const context = buildContext();
  const best = await detectBestSafe(context);
  if (!best) return false;
  currentAdapter = best.adapter;
  lastContext = context;
  return true;
}

/**
 * Handle a DETECT_FORM message.
 *
 * @returns The reply with the detection result.
 */
async function handleDetectForm(): Promise<ContentReply> {
  const context = buildContext();
  const best = await detectBestSafe(context);
  if (!best) {
    currentAdapter = null;
    lastContext = null;
    lastForm = null;
    return { ok: true, detection: { detected: false, confidence: 0, platform: 'none' } };
  }
  currentAdapter = best.adapter;
  lastContext = context;
  return { ok: true, detection: best.detection };
}

/**
 * Handle an EXTRACT_FORM message.
 *
 * @returns The reply with the normalized form.
 */
async function handleExtractForm(): Promise<ContentReply> {
  try {
    if (!(await ensureAdapter())) return { ok: false, error: 'no form detected' };
    const form = await currentAdapter!.extractForm(lastContext!);
    lastForm = form;
    return { ok: true, form };
  } catch (error) {
    return { ok: false, error: errorMessage(error) };
  }
}

/**
 * Handle a GET_FORM_STATE message.
 *
 * @returns The reply with the form state.
 */
async function handleGetFormState(): Promise<ContentReply> {
  if (!(await ensureAdapter())) return { ok: false, error: 'no form detected' };
  const state = await currentAdapter!.getFormState();
  return { ok: true, state };
}

/**
 * Resolve a question by id, re-extracting the form first when needed.
 *
 * @param questionId - The question id to find.
 * @returns The normalized question, or null.
 */
async function findQuestion(questionId: string): Promise<NormalizedQuestion | null> {
  if (!lastForm) {
    if (!(await ensureAdapter())) return null;
    lastForm = await currentAdapter!.extractForm(lastContext!);
  }
  return lastForm.sections.flatMap((section) => section.questions).find((q) => q.id === questionId) ?? null;
}

/**
 * Handle a FILL_FIELD message.
 *
 * @param payload - Message payload with questionId and answer.
 * @returns The reply with the fill result.
 */
async function handleFillField(payload: NonNullable<IncomingMessage['payload']>): Promise<ContentReply> {
  if (!(await ensureAdapter())) return { ok: false, error: 'no form detected' };
  const question = await findQuestion(payload.questionId ?? '');
  if (!question) return { ok: false, error: 'question not found' };
  if (!payload.answer) return { ok: false, error: 'answer missing' };
  const result = await currentAdapter!.fillField(question, payload.answer);
  return { ok: true, result };
}

/**
 * Handle a VALIDATE_FIELD message.
 *
 * @param payload - Message payload with questionId.
 * @returns The reply with the validation result.
 */
async function handleValidateField(payload: NonNullable<IncomingMessage['payload']>): Promise<ContentReply> {
  if (!(await ensureAdapter())) return { ok: false, error: 'no form detected' };
  const question = await findQuestion(payload.questionId ?? '');
  if (!question) return { ok: false, error: 'question not found' };
  const result = await currentAdapter!.validateField(question);
  return { ok: true, result };
}

/**
 * Handle a NAVIGATE message.
 *
 * @param payload - Message payload with the direction.
 * @returns The reply with the navigation result.
 */
async function handleNavigate(payload: NonNullable<IncomingMessage['payload']>): Promise<ContentReply> {
  if (!(await ensureAdapter())) return { ok: false, error: 'no form detected' };
  const direction = payload.direction === 'previous' ? 'previous' : 'next';
  const result = await currentAdapter!.navigate(direction);
  return { ok: true, result };
}

/**
 * Handle a SUBMIT_FORM message: click the form's submit button (or fall
 * back to the adapter's next action when the submit button is the
 * terminal pager action).
 *
 * @returns The reply with the submission result.
 */
async function handleSubmitForm(): Promise<ContentReply> {
  const button = findSubmitButton(document);
  if (button) {
    button.click();
    return {
      ok: true,
      result: { success: true, message: 'submit button clicked', confirmedUrl: location.href },
    };
  }
  if (currentAdapter) {
    try {
      const navigation = await currentAdapter.navigate('next');
      if (navigation.success) {
        return {
          ok: true,
          result: { success: true, message: 'submitted via next action', confirmedUrl: location.href },
        };
      }
    } catch {
      // Fall through to the failure reply.
    }
  }
  return { ok: true, result: { success: false, message: 'no submit button found' } };
}

/**
 * Handle one content-script message and produce the plain-object reply.
 * Exported for tests.
 *
 * @param raw - The received message.
 * @returns The reply object.
 */
export async function handleMessage(raw: unknown): Promise<ContentReply> {
  const message = (raw ?? {}) as IncomingMessage;
  switch (message.type) {
    case 'PING':
      return { ok: true, platform: 'content' };
    case 'DETECT_FORM':
      return handleDetectForm();
    case 'GET_PAGE_CONTEXT':
      return { ok: true, pageContext: extractPageContext(document, location.href) };
    case 'EXTRACT_FORM':
      return handleExtractForm();
    case 'GET_FORM_STATE':
      return handleGetFormState();
    case 'FILL_FIELD':
      return handleFillField(message.payload ?? {});
    case 'VALIDATE_FIELD':
      return handleValidateField(message.payload ?? {});
    case 'NAVIGATE':
      return handleNavigate(message.payload ?? {});
    case 'SUBMIT_FORM':
      return handleSubmitForm();
    default:
      return { ok: false, error: 'unknown message type' };
  }
}

// Publish a human-handoff alert on initial load and when dynamic page content changes.
let lastAttentionId = '';
function publishAttention(): void {
  const notice = detectAttention(document, location.href);
  if (!notice || notice.id === lastAttentionId) return;
  lastAttentionId = notice.id;
  if (typeof chrome !== 'undefined' && chrome.runtime?.sendMessage) {
    void Promise.resolve(chrome.runtime.sendMessage({ type: 'ATTENTION_REQUIRED', payload: notice })).catch(() => undefined);
  }
}

if (typeof document !== 'undefined') {
  const scheduleAttentionCheck = (): void => { setTimeout(publishAttention, 250); };
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', scheduleAttentionCheck, { once: true });
  } else {
    scheduleAttentionCheck();
  }
  if (typeof MutationObserver !== 'undefined' && document.documentElement) {
    let pending = false;
    const observer = new MutationObserver(() => {
      if (pending) return;
      pending = true;
      setTimeout(() => {
        pending = false;
        publishAttention();
      }, 500);
    });
    observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true });
  }
}

// Register the runtime message listener when running inside the extension.
if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    handleMessage(message)
      .then((reply) => sendResponse(reply))
      .catch((error: unknown) => sendResponse({ ok: false, error: errorMessage(error) }));
    // Keep the message channel open for the async reply.
    return true;
  });
}
