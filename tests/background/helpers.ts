/**
 * Chrome-free test doubles shared by the background-layer tests: an
 * in-memory KeyValueStore, fixture builders for forms/configs, a scripted
 * fake content script implementing the content message contract, and small
 * async utilities.
 */
import type { SessionConfig, ExtensionMessage } from '../../src/shared/messaging';
import type {
  AdapterCapabilities,
  AnswerDataset,
  DetectionResult,
  FormOption,
  FormState,
  KeyValueStore,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  QuestionType,
} from '../../src/shared/types';
import { normalizeText } from '../../src/shared/utils';

/** Narrowed message types used to read payloads type-safely. */
type FillFieldMessage = Extract<ExtensionMessage, { type: 'FILL_FIELD' }>;
type QuestionUpdateMessage = Extract<ExtensionMessage, { type: 'QUESTION_UPDATE' }>;

// ---------------------------------------------------------------------------
// Fake storage
// ---------------------------------------------------------------------------

/** In-memory KeyValueStore implementing the shared storage contract. */
export class FakeKeyValueStore implements KeyValueStore {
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

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const CAPABILITIES: AdapterCapabilities = {
  navigation: true,
  previousNavigation: false,
  conditionalQuestions: false,
  fileUpload: false,
  submission: true,
  validation: true,
  imageQuestions: false,
  dynamicQuestions: false,
};

/** Build a normalized question with sensible defaults. */
export function makeQuestion(
  id: string,
  overrides: Partial<NormalizedQuestion> = {},
): NormalizedQuestion {
  return {
    id,
    title: id,
    type: 'short_text' as QuestionType,
    required: false,
    locator: { strategy: 'css', selector: `#${id}` },
    ...overrides,
  };
}

/** Build choice options from labels (id = normalized label). */
export function makeOptions(...labels: string[]): FormOption[] {
  return labels.map((label) => ({ id: normalizeText(label), label }));
}

/** Build a normalized form; each array argument becomes one section. */
export function makeForm(sections: NormalizedQuestion[][]): NormalizedForm {
  return {
    id: 'form-1',
    platform: 'test',
    url: 'https://form.example/page',
    title: 'Test form',
    sections: sections.map((questions, index) => ({
      id: `section-${index + 1}`,
      title: `Section ${index + 1}`,
      questions,
    })),
    capabilities: { ...CAPABILITIES },
  };
}

/** Build a session config; defaults describe a non-ai, manual session. */
export function makeConfig(overrides: Partial<SessionConfig> = {}): SessionConfig {
  return {
    executionMode: 'non-ai',
    sources: {
      answerKey: true,
      memory: false,
      vectorStore: false,
      attachments: false,
      generalKnowledge: false,
    },
    prompt: {},
    navigation: {
      autoNext: false,
      autoPrevious: 'disabled',
      stopOnUnresolved: false,
      waitForDynamicSections: false,
    },
    submission: { mode: 'manual', reviewBeforeSubmit: false, requireAllAnswered: false },
    confidenceThreshold: 0.1,
    memoryFiles: [],
    ...overrides,
  };
}

/** Store an answer key using the background storage layout. */
export async function storeAnswerKey(
  store: KeyValueStore,
  name: string,
  entries: { questionText: string; answers: string[] }[],
): Promise<void> {
  const dataset: AnswerDataset = {
    source: name,
    format: 'json',
    entries: entries.map((entry) => ({
      questionText: entry.questionText,
      normalizedQuestionText: normalizeText(entry.questionText),
      answers: entry.answers,
      source: name,
    })),
  };
  await store.set(`answerKeys/${name}`, { name, format: 'json', dataset });
}

// ---------------------------------------------------------------------------
// Fake content script (implements the content message contract)
// ---------------------------------------------------------------------------

export type FillMode = 'ok' | 'fail' | 'unverified';

export interface FakeContentOptions {
  form: NormalizedForm;
  formState: FormState;
  detection?: DetectionResult;
  fillMode?: Record<string, FillMode>;
  fillDelayMs?: number;
  navigateFails?: boolean;
  submitResult?: { success: boolean; message?: string; confirmedUrl?: string };
}

/**
 * Scripted fake content script. Replies follow the frozen content contract:
 * DETECT_FORM / EXTRACT_FORM / GET_FORM_STATE / FILL_FIELD / NAVIGATE /
 * SUBMIT_FORM (and PING). Behavior is adjusted through public fields.
 */
export class FakeContentScript {
  readonly sent: ExtensionMessage[] = [];
  form: NormalizedForm;
  formState: FormState;
  detection: DetectionResult;
  fillMode: Record<string, FillMode>;
  fillDelayMs: number;
  navigateFails: boolean;
  submitResult: { success: boolean; message?: string; confirmedUrl?: string };
  navigateCount = 0;
  submitCount = 0;
  extractCount = 0;
  /** Invoked on a successful NAVIGATE; used to swap form/formState. */
  onNavigate?: () => void;

  constructor(options: FakeContentOptions) {
    this.form = options.form;
    this.formState = options.formState;
    this.detection =
      options.detection ?? { detected: true, confidence: 0.95, platform: 'test' };
    this.fillMode = options.fillMode ?? {};
    this.fillDelayMs = options.fillDelayMs ?? 0;
    this.navigateFails = options.navigateFails ?? false;
    this.submitResult = options.submitResult ?? {
      success: true,
      confirmedUrl: 'https://form.example/submitted',
    };
  }

  /** sendTab-compatible sender bound to this fake. */
  readonly sendTab = <T>(message: unknown): Promise<T> => {
    const msg = message as ExtensionMessage;
    this.sent.push(msg);
    switch (msg.type) {
      case 'PING':
        return Promise.resolve({ ok: true, platform: 'content' } as T);
      case 'DETECT_FORM':
        return Promise.resolve({ ok: true, detection: this.detection } as T);
      case 'EXTRACT_FORM':
        this.extractCount += 1;
        return Promise.resolve({ ok: true, form: this.form } as T);
      case 'GET_FORM_STATE':
        return Promise.resolve({ ok: true, state: this.formState } as T);
      case 'FILL_FIELD': {
        const questionId = (msg as FillFieldMessage).payload.questionId;
        const mode = this.fillMode[questionId] ?? 'ok';
        const reply = this.fillReply(questionId, mode);
        if (this.fillDelayMs > 0) {
          return new Promise<T>((resolve) => {
            setTimeout(() => resolve(reply as T), this.fillDelayMs);
          });
        }
        return Promise.resolve(reply as T);
      }
      case 'NAVIGATE': {
        this.navigateCount += 1;
        if (this.navigateFails) {
          return Promise.resolve({ ok: false, error: 'navigation rejected by host' } as T);
        }
        this.onNavigate?.();
        return Promise.resolve({ ok: true, result: { success: true, formChanged: true } } as T);
      }
      case 'SUBMIT_FORM': {
        this.submitCount += 1;
        return Promise.resolve({ ok: true, result: this.submitResult } as T);
      }
      default:
        return Promise.reject(new Error(`fake content: unexpected message ${String(msg.type)}`));
    }
  };

  private fillReply(questionId: string, mode: FillMode): {
    ok: boolean;
    result: { questionId: string; success: boolean; verified?: boolean; message?: string };
  } {
    if (mode === 'fail') {
      return { ok: true, result: { questionId, success: false, message: 'fill failed' } };
    }
    if (mode === 'unverified') {
      // First attempt succeeds but is unverified; later attempts verify.
      this.fillMode[questionId] = 'ok';
      return { ok: true, result: { questionId, success: true, verified: false } };
    }
    return { ok: true, result: { questionId, success: true, verified: true } };
  }

  /** All sent messages of a given type. */
  sentOf(type: ExtensionMessage['type']): ExtensionMessage[] {
    return this.sent.filter((message) => message.type === type);
  }

  /** Payloads of FILL_FIELD messages: the answers that were sent. */
  fillPayloads(): { questionId: string; answer: NormalizedAnswer }[] {
    return this.sentOf('FILL_FIELD').map(
      (message) => (message as FillFieldMessage).payload,
    );
  }
}

// ---------------------------------------------------------------------------
// Broadcast collector
// ---------------------------------------------------------------------------

/** Records every ExtensionMessage broadcast to the UI. */
export class BroadcastCollector {
  readonly messages: ExtensionMessage[] = [];

  readonly broadcast = (message: ExtensionMessage): void => {
    this.messages.push(message);
  };

  of(type: ExtensionMessage['type']): ExtensionMessage[] {
    return this.messages.filter((message) => message.type === type);
  }

  questionStatuses(): { id: string; status: string }[] {
    return this.of('QUESTION_UPDATE').map((message) => {
      const payload = (message as QuestionUpdateMessage).payload;
      return { id: payload.question.id, status: payload.status };
    });
  }
}

// ---------------------------------------------------------------------------
// Async utilities
// ---------------------------------------------------------------------------

/** Poll until `ready` returns true; throws after `timeoutMs`. */
export async function waitFor(
  ready: () => boolean,
  timeoutMs = 2000,
  intervalMs = 5,
): Promise<void> {
  const start = Date.now();
  while (!ready()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error('waitFor timed out');
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** Sleep for the given milliseconds (real timers). */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Default form state fixture for a single-section submittable form. */
export function singleSectionState(overrides: Partial<FormState> = {}): FormState {
  return {
    sectionIndex: 0,
    totalSections: 1,
    answeredCount: 0,
    requiredRemaining: 0,
    canGoNext: false,
    canGoPrevious: false,
    canSubmit: true,
    ...overrides,
  };
}
