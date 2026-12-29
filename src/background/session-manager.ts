/**
 * Session orchestration for the MV3 background service worker.
 *
 * The SessionManager owns the full lifecycle of one form-filling session on
 * one tab: detection, extraction, answering, field filling, navigation and
 * (in automatic mode) submission. It is chrome-free: every capability
 * (tab messaging, persistence, provider registry) is injected through the
 * constructor so the whole state machine is unit-testable.
 */
import { AnswerOrchestrator } from '../answering';
import { AttachmentManager, MarkdownMemory, RetrievalEngine } from '../knowledge';
import type { ProviderRegistry } from '../providers';
import { SessionStore } from '../storage/storage-manager';
import type { PersistedSession } from '../storage/storage-manager';
import { NavigationManager } from '../navigation/navigation-manager';
import { CAPTCHA_DETECTED_REASON, SubmissionController } from '../submission/submission-controller';
import { validateAnswer, validateFormAnswers } from '../validation/answer-validator';
import type {
  AnswerContext,
  AnswerDataset,
  DetectionResult,
  FillResult,
  FormState,
  KeyValueStore,
  LLMProvider,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
  ResumeProfile,
  PageContext,
} from '../shared/types';
import type {
  AnswerKeyFormat,
  ExtensionMessage,
  SessionConfig,
  SessionProgress,
  SessionState,
} from '../shared/messaging';
import { generateId, normalizeText } from '../shared/utils';
import { isResumeUploadQuestion, requiresApplicantConfirmation, selectResumeProfile } from '../job-applications/resume-selector';

/** Answer-key storage prefix owned by the background layer. */
const ANSWER_KEY_PREFIX = 'answerKeys/';
const RESUME_PROFILE_PREFIX = 'resumeProfiles/';
const JOB_APPLICATION_GUARDRAILS = 'Use the selected resume and user-provided memory as the only sources of truth for personal history. Never invent employers, dates, degrees, certifications, skills, metrics, work authorization, compensation or legal declarations. If a fact is unknown, return null and require applicant confirmation.';

/** Dependencies injected into a SessionManager (all chrome-free). */
export interface SessionManagerDeps {
  /** Tab the session runs against. */
  tabId: number;
  /** Delivers a message to the tab's content script; resolves with its reply. */
  sendTab: <T = unknown>(message: unknown) => Promise<T>;
  /** Broadcasts a message (e.g. SESSION_UPDATE) to the extension UI. */
  broadcast: (message: ExtensionMessage) => void;
  /** Local key-value store backing memory, retrieval and session persistence. */
  store: KeyValueStore;
  /** Registry used to build an LLM provider for 'ai' / 'hybrid' sessions. */
  providerRegistry: ProviderRegistry;
  /**
   * Optional CAPTCHA / anti-automation check supplied by a caller with DOM
   * access (the service worker has none). Must return true when automatic
   * submission must be refused; defaults to "no signals".
   */
  detectCaptcha?: () => boolean;
}

/** Entry shape used by the answer-key storage layout. */
interface StoredAnswerKey {
  name: string;
  format: AnswerKeyFormat;
  dataset: AnswerDataset;
}

/**
 * Load the answer key the session should use.
 *
 * Strategy (per spec): when no key is stored, return undefined; when exactly
 * one key is stored, use it; when several keys exist, merge the entries of
 * all of them (keys are visited in lexicographic order for determinism).
 */
export async function pickActiveAnswerKey(
  store: KeyValueStore,
): Promise<AnswerDataset | undefined> {
  const keys = (await store.keys(ANSWER_KEY_PREFIX)).slice().sort();
  if (keys.length === 0) return undefined;
  const datasets: AnswerDataset[] = [];
  for (const key of keys) {
    const entry = await store.get<StoredAnswerKey>(key);
    if (entry && entry.dataset && Array.isArray(entry.dataset.entries)) {
      datasets.push(entry.dataset);
    }
  }
  if (datasets.length === 0) return undefined;
  if (datasets.length === 1) return datasets[0];
  return {
    entries: datasets.flatMap((dataset) => dataset.entries),
    source: 'merged:answerKeys',
    format: datasets[0].format,
  };
}

/** Outcome of applying an answer to one question. */
type AnswerOutcome = 'answered' | 'review' | 'manual' | 'failed';

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Stateful orchestrator for one form-filling session on one tab.
 *
 * Lifecycle: start() -> detecting -> running (per-section answer loops) ->
 * awaiting_review / submitting -> done | error. pause()/resume()/stop()
 * control the run loop; retry() re-answers a single question. Progress is
 * persisted through SessionStore after every state change so a killed
 * service worker can be recovered (recovery is decided by the caller, never
 * automatically by this class).
 */
export class SessionManager {
  /** Stable session identifier (generateId('session')). */
  readonly sessionId: string;

  /** Current answers keyed by question id. */
  answers: Record<string, NormalizedAnswer> = {};

  /** Questions of the section currently being processed. */
  questions: NormalizedQuestion[] = [];

  private readonly store: KeyValueStore;
  private readonly sessionStore: SessionStore;
  private readonly memory: MarkdownMemory;
  private readonly retrieval: RetrievalEngine;
  private readonly attachments: AttachmentManager;
  private readonly navigation: NavigationManager;
  private readonly submission: SubmissionController;

  private config: SessionConfig | undefined;
  private form: NormalizedForm | undefined;
  private orchestrator: AnswerOrchestrator | undefined;
  private provider: LLMProvider | undefined;
  private selectedResumeProfile: ResumeProfile | undefined;
  private progress: SessionProgress;
  private failedIds = new Set<string>();
  private seenIds = new Set<string>();
  private cachedDataset: AnswerDataset | undefined;
  private datasetLoaded = false;

  private stopRequested = false;
  private gate: Promise<void> | null = null;
  private gateResolve: (() => void) | null = null;

  constructor(private readonly deps: SessionManagerDeps) {
    this.sessionId = generateId('session');
    this.store = deps.store;
    // MarkdownMemory defaults are ensured by the service worker at install time.
    this.memory = new MarkdownMemory(deps.store);
    this.retrieval = new RetrievalEngine(deps.store);
    this.attachments = new AttachmentManager(deps.store, this.sessionId, this.retrieval);
    this.sessionStore = new SessionStore(deps.store);
    this.navigation = new NavigationManager(deps.sendTab);
    this.submission = new SubmissionController(deps.sendTab);
    this.progress = {
      sessionId: this.sessionId,
      state: 'idle',
      totalQuestions: 0,
      answeredCount: 0,
      failedCount: 0,
    };
    // Intentionally NOT auto-resumed on construction (the service worker decides).
  }

  // ---------------------------------------------------------------------------
  // Public control surface
  // ---------------------------------------------------------------------------

  /**
   * Start (or restart) the session against the tab: detect, extract the
   * current section, broadcast pending questions, then answer section by
   * section. Failures end the session in the 'error' state with a
   * SESSION_ENDED broadcast; start() itself never rejects.
   */
  async start(config: SessionConfig): Promise<void> {
    if (config.jobApplication?.enabled) {
      config = {
        ...config,
        submission: { ...config.submission, mode: 'manual', reviewBeforeSubmit: true },
        prompt: { ...config.prompt, global: [config.prompt.global, JOB_APPLICATION_GUARDRAILS].filter(Boolean).join('\n\n') },
      };
    }
    this.config = config;
    this.provider = undefined;
    this.selectedResumeProfile = undefined;
    this.stopRequested = false;
    this.releaseGate();
    this.answers = {};
    this.questions = [];
    this.form = undefined;
    this.failedIds = new Set();
    this.seenIds = new Set();
    this.cachedDataset = undefined;
    this.datasetLoaded = false;
    this.progress = {
      sessionId: this.sessionId,
      state: 'idle',
      totalQuestions: 0,
      answeredCount: 0,
      failedCount: 0,
    };

    this.setState('detecting');

    // One orchestrator per session (built before any question is answered).
    try {
      this.orchestrator = await this.buildOrchestrator(config);
      if (this.stopRequested) return;
    } catch (error) {
      if (!this.stopRequested) {
        this.failSession(`Failed to initialize the answering engine: ${errorMessage(error)}`);
      }
      return;
    }

    // 1. Detection.
    let detection: DetectionResult | undefined;
    try {
      const reply = await this.deps.sendTab<{ ok: boolean; detection?: DetectionResult; error?: string }>(
        { type: 'DETECT_FORM' },
      );
      if (this.stopRequested) return;
      if (!reply || reply.ok === false) {
        throw new Error(reply?.error ?? 'DETECT_FORM failed');
      }
      detection = reply.detection;
    } catch (error) {
      if (!this.stopRequested) this.failSession(`Form detection failed: ${errorMessage(error)}`);
      return;
    }
    if (this.stopRequested) return;
    if (!detection || !detection.detected) {
      this.failSession(detection?.details ?? 'No supported form detected on this page');
      return;
    }

    // Use visible job requirements to select one of the user's local resume profiles.
    if (config.jobApplication?.enabled) {
      try {
        const pageReply = await this.deps.sendTab<{ ok: boolean; pageContext?: PageContext }>({
          type: 'GET_PAGE_CONTEXT',
        });
        if (this.stopRequested) return;
        const pageContext = pageReply?.pageContext;
        if (pageReply?.ok && pageContext?.isJobApplication) {
          const profiles = await this.loadResumeProfiles();
          const selection = await selectResumeProfile(
            pageContext,
            profiles,
            config.jobApplication.autoSelectResume === false ? undefined : this.provider,
          );
          if (this.stopRequested) return;
          if (selection) {
            this.selectedResumeProfile = selection.profile;
            this.progress.selectedResumeProfile = {
              id: selection.profile.id,
              name: selection.profile.name,
              confidence: selection.confidence,
              rationale: selection.rationale,
            };
            this.setState(
              'detecting',
              'Selected resume: ' + selection.profile.name + ' (' + selection.method + ', ' +
                Math.round(selection.confidence * 100) + '% confidence)',
            );
          } else {
            this.setState('detecting', 'Job application detected, but no resume profiles are saved yet.');
          }
        }
      } catch {
        // Job-page classification is best-effort; generic form filling remains available.
      }
    }
    if (this.stopRequested) return;

    // 2. Extraction of the current section.
    let form: NormalizedForm;
    try {
      const reply = await this.deps.sendTab<{ ok: boolean; form?: NormalizedForm; error?: string }>({
        type: 'EXTRACT_FORM',
      });
      if (this.stopRequested) return;
      if (!reply || reply.ok === false || !reply.form) {
        throw new Error(reply?.error ?? 'EXTRACT_FORM failed');
      }
      form = reply.form;
    } catch (error) {
      if (!this.stopRequested) this.failSession(`Form extraction failed: ${errorMessage(error)}`);
      return;
    }
    if (this.stopRequested) return;
    this.form = form;

    const state = await this.fetchFormState();
    if (this.stopRequested) return;
    this.progress.sectionIndex = state?.sectionIndex ?? 0;
    const questions = this.currentQuestions(form, state);
    this.registerQuestions(questions);
    this.questions = questions;

    // 3. Answer section by section.
    this.setState('running');
    await this.runSession();
  }

  /**
   * Pause the run loop. The in-flight question completes, then the loop halts
   * at the next question boundary until resume() is called.
   */
  pause(): void {
    if (this.progress.state !== 'running') return;
    if (!this.gate) {
      this.gate = new Promise<void>((resolve) => {
        this.gateResolve = resolve;
      });
    }
    this.setState('paused');
  }

  /** Resume a paused run loop. */
  resume(): void {
    if (this.progress.state !== 'paused') return;
    this.releaseGate();
    this.setState('running');
  }

  /**
   * Stop the session. The run loop terminates at the next check point, the
   * persisted session record is cleared (stop persists nothing more) and a
   * SESSION_ENDED broadcast is emitted.
   */
  stop(): void {
    if (this.isTerminal()) return;
    this.stopRequested = true;
    this.releaseGate();
    this.progress.state = 'done';
    this.progress.message = 'Session stopped';
    this.progress.currentQuestionId = undefined;
    this.deps.broadcast({ type: 'SESSION_ENDED', payload: { ...this.progress } });
    void this.sessionStore.clear().catch(() => undefined);
  }

  /**
   * Re-answer a single question. With `manualValue` a manual answer
   * (source 'manual', confidence 1) is created; otherwise the answering
   * engine runs again for that question. Filling, validation and progress
   * broadcasts happen exactly like in the section loop.
   */
  async retry(questionId: string, manualValue?: string): Promise<void> {
    const config = this.config;
    const orchestrator = this.orchestrator;
    if (!config || !orchestrator) {
      throw new Error('Session has not started');
    }
    const question = this.findQuestion(questionId);
    if (!question) {
      throw new Error(`Unknown question: ${questionId}`);
    }

    const manual = manualValue !== undefined;
    let answer: NormalizedAnswer | undefined;
    if (manual) {
      answer = this.toManualAnswer(question, manualValue as string);
    } else {
      try {
        answer = await this.answerQuestion(question, config, orchestrator);
      } catch {
        answer = undefined;
      }
    }

    if (this.stopRequested) return;
    const outcome = await this.applyAnswer(question, answer, manual);
    if (this.stopRequested) return;
    if (outcome === 'failed' && question.required && config.navigation.stopOnUnresolved) {
      this.setState('awaiting_review', `Unresolved required question: ${question.title}`);
      return;
    }
    this.deps.broadcast({ type: 'SESSION_UPDATE', payload: { ...this.progress } });
  }

  /** Snapshot of the current session progress. */
  getProgress(): SessionProgress {
    return { ...this.progress };
  }

  // ---------------------------------------------------------------------------
  // Run loop
  // ---------------------------------------------------------------------------

  /** Answer the current section, then navigate / submit / park as configured. */
  private async runSession(): Promise<void> {
    for (;;) {
      const sectionCompleted = await this.runSection();
      if (this.stopRequested || this.isTerminal()) return;
      if (!(await this.waitWhilePaused())) return;
      if (this.stopRequested || this.isTerminal()) return;
      // The section loop stopped early (e.g. unresolved required question):
      // the whole run terminates in its current state.
      if (!sectionCompleted) return;
      const continueRunning = await this.afterSection();
      if (!continueRunning || this.stopRequested || this.isTerminal()) return;
    }
  }

  /** Answer the current section, honoring pause/stop. Returns whether all
   * questions of the section were processed (false when the loop stopped
   * early, e.g. on an unresolved required question). */
  private async runSection(): Promise<boolean> {
    const config = this.config;
    const orchestrator = this.orchestrator;
    if (!config || !orchestrator) return false;

    for (const question of this.questions) {
      if (!(await this.waitWhilePaused())) return false;
      if (this.stopRequested) return false;

      this.progress.currentQuestionId = question.id;

      let answer: NormalizedAnswer | undefined;
      try {
        answer = await this.answerQuestion(question, config, orchestrator);
      } catch {
        answer = undefined;
      }
      if (this.stopRequested) return false;

      const outcome = await this.applyAnswer(question, answer, false);
      if (this.stopRequested) return false;
      this.deps.broadcast({ type: 'SESSION_UPDATE', payload: { ...this.progress } });
      void this.persist().catch(() => undefined);

      if (outcome === 'failed' && question.required && config.navigation.stopOnUnresolved) {
        this.setState('awaiting_review', `Unresolved required question: ${question.title}`);
        return false;
      }
    }
    this.progress.currentQuestionId = undefined;
    return true;
  }

  /**
   * Decide what happens after a section finished. Returns true when a new
   * section was loaded and the run should continue, false otherwise.
   */
  private async afterSection(): Promise<boolean> {
    const config = this.config as SessionConfig;
    const state = await this.fetchFormState();
    const hasNext = state ? state.canGoNext && !state.canSubmit : false;

    // Manual submission must not prevent navigation through intermediate pages.
    // It only controls the final submit action.
    if (hasNext && config.navigation.autoNext && state?.canGoNext) {
      return this.goToNextSection();
    }
    if (hasNext) {
      this.setState('awaiting_review', 'Automatic navigation disabled');
      return false;
    }

    this.setState('awaiting_review', state?.canSubmit ? 'Ready for review' : 'No further sections');
    const automatic =
      config.submission.mode === 'automatic' &&
      state !== null &&
      state.canSubmit &&
      !config.submission.reviewBeforeSubmit;
    if (automatic && state) {
      await this.attemptAutoSubmit(state);
    }
    return false;
  }

  /** Navigate to the next section and reload its questions. */
  private async goToNextSection(): Promise<boolean> {
    let outcome: { result: { success: boolean; message?: string }; form?: NormalizedForm };
    try {
      outcome = await this.navigation.goNext();
    } catch (error) {
      this.failSession(`Navigation failed: ${errorMessage(error)}`);
      return false;
    }
    if (!outcome.result.success) {
      this.failSession(outcome.result.message ?? 'Navigation to the next section failed');
      return false;
    }
    if (outcome.form) {
      this.form = outcome.form;
    }
    if (!this.form) {
      this.failSession('Form state lost after navigation');
      return false;
    }
    const state = await this.fetchFormState();
    if (state) this.progress.sectionIndex = state.sectionIndex;
    const questions = this.currentQuestions(this.form, state);
    this.registerQuestions(questions);
    this.questions = questions;
    void this.persist().catch(() => undefined);
    return true;
  }

  /** Automatic submission: preflight, submit, then done/error. */
  private async attemptAutoSubmit(state: FormState): Promise<void> {
    const config = this.config as SessionConfig;
    const issues = this.form ? validateFormAnswers(this.form, this.answers) : [];
    const captchaDetected = this.deps.detectCaptcha ? this.deps.detectCaptcha() : false;
    const preflight = await this.submission.preflight(
      state,
      issues,
      config.submission,
      captchaDetected,
    );
    if (!preflight.allowed) {
      if (preflight.reason === CAPTCHA_DETECTED_REASON) {
        // Never auto-submit through CAPTCHA or anti-automation protections.
        this.failSession(`Automatic submission refused: ${preflight.reason}`);
      } else {
        this.setState('awaiting_review', `Automatic submission blocked: ${preflight.reason ?? 'unknown reason'}`);
      }
      return;
    }
    if (this.stopRequested) return;

    this.setState('submitting');
    try {
      const result = await this.submission.submit();
      if (result.success) {
        this.finishSession(result.message ?? 'Form submitted');
      } else {
        this.failSession(result.message ?? 'Submission failed');
      }
    } catch (error) {
      this.failSession(`Submission failed: ${errorMessage(error)}`);
    }
  }

  /**
   * Validate, fill and record the answer for one question. Shared by the
   * section loop and retry(). Unverified fills are retried once.
   */
  private async applyAnswer(
    question: NormalizedQuestion,
    answer: NormalizedAnswer | undefined,
    manual: boolean,
  ): Promise<AnswerOutcome> {
    const config = this.config as SessionConfig;

    // Unresolved answers (engine placeholders carry a null/empty value) are
    // recorded as failures and never sent to the field adapter.
    const unresolved =
      !answer ||
      answer.value === null ||
      answer.value === undefined ||
      answer.value === '' ||
      (Array.isArray(answer.value) && answer.value.length === 0);
    if (unresolved) {
      this.recordFailure(question, answer);
      return 'failed';
    }
    const issue = validateAnswer(question, answer);
    if (issue) {
      this.recordFailure(question, answer);
      return 'failed';
    }
    const fill = await this.fillWithRetry(question, answer);
    if (this.stopRequested) return 'failed';
    if (!fill) {
      this.recordFailure(question, answer);
      return 'failed';
    }

    const safeAnswer = answer.fileData ? { ...answer, fileData: undefined } : answer;
    this.recordSuccess(question, safeAnswer);
    const needsReview =
      !manual &&
      (answer.needsReview === true ||
        (typeof answer.confidence === 'number' && answer.confidence < config.confidenceThreshold));
    const status: AnswerOutcome = manual ? 'manual' : needsReview ? 'review' : 'answered';
    this.deps.broadcast({ type: 'QUESTION_UPDATE', payload: { question, answer: safeAnswer, status } });
    return status;
  }

  /** Send FILL_FIELD; exactly one extra attempt when the fill was unverified. */
  private async fillWithRetry(
    question: NormalizedQuestion,
    answer: NormalizedAnswer,
  ): Promise<FillResult | null> {
    const send = (): Promise<{ ok: boolean; result?: FillResult; error?: string } | undefined> =>
      this.deps
        .sendTab<{ ok: boolean; result?: FillResult; error?: string }>({
          type: 'FILL_FIELD',
          payload: { questionId: question.id, answer },
        })
        .catch(() => undefined);

    if (this.stopRequested) return null;
    const first = await send();
    if (this.stopRequested || !first || first.ok === false || !first.result) return null;
    if (first.result.success && first.result.verified !== false) return first.result;
    if (!first.result.success) return null; // outright failure: no retry
    // Success but not verified: one retry so the value can stick.
    if (this.stopRequested) return null;
    const second = await send();
    if (this.stopRequested) return null;
    if (second && second.ok !== false && second.result && second.result.success) {
      return second.result;
    }
    return null;
  }

  // ---------------------------------------------------------------------------
  // Answering context
  // ---------------------------------------------------------------------------

  /** Build the AnswerContext for one question from the configured sources. */
  private async buildContext(
    question: NormalizedQuestion,
    config: SessionConfig,
  ): Promise<AnswerContext> {
    const context: AnswerContext = { memorySnippets: [], retrievedChunks: [] };

    if (config.sources.answerKey) {
      const dataset = await this.getActiveDataset();
      if (dataset) context.answerDataset = dataset;
    }
    if (config.sources.memory && config.memoryFiles.length > 0) {
      try {
        context.memorySnippets = await this.memory.getSnippets(config.memoryFiles);
      } catch {
        context.memorySnippets = [];
      }
    }
    if (config.sources.vectorStore) {
      try {
        context.retrievedChunks = await this.retrieval.search(question.title, 5);
      } catch {
        context.retrievedChunks = [];
      }
    } else if (config.sources.attachments) {
      try {
        context.retrievedChunks = (await this.attachments.getChunks()).slice(0, 5);
      } catch {
        context.retrievedChunks = [];
      }
    }
    if (config.jobApplication?.enabled && this.selectedResumeProfile) {
      context.retrievedChunks.unshift({
        source: 'resume:' + this.selectedResumeProfile.name,
        text: this.selectedResumeProfile.text.slice(0, 30000),
        score: 1,
      });
    }
    return context;
  }

  /** Load saved resume profiles from local extension storage. */
  private async loadResumeProfiles(): Promise<ResumeProfile[]> {
    const keys = (await this.store.keys(RESUME_PROFILE_PREFIX)).sort();
    const profiles: ResumeProfile[] = [];
    for (const key of keys) {
      const profile = await this.store.get<ResumeProfile>(key);
      if (profile?.id && profile.text && profile.dataUrl) profiles.push(profile);
    }
    return profiles;
  }

  /** Avoid guessing applicant declarations and attach the selected resume file. */
  private async answerQuestion(
    question: NormalizedQuestion,
    config: SessionConfig,
    orchestrator: AnswerOrchestrator,
  ): Promise<NormalizedAnswer> {
    const questionText = question.title + ' ' + (question.description ?? '');
    if (config.jobApplication?.enabled && requiresApplicantConfirmation(questionText)) {
      return {
        questionId: question.id,
        questionTitle: question.title,
        value: null,
        source: 'manual',
        confidence: 0,
        needsReview: true,
        explanation: 'Requires your confirmation. FormPilot will not guess personal, legal, eligibility or compensation information.',
      };
    }
    if (
      config.jobApplication?.enabled &&
      this.selectedResumeProfile &&
      question.type === 'file_upload' &&
      isResumeUploadQuestion(questionText)
    ) {
      return {
        questionId: question.id,
        questionTitle: question.title,
        value: this.selectedResumeProfile.fileName,
        source: 'memory',
        confidence: 1,
        explanation: 'Attached the resume selected for this job.',
        fileData: {
          fileName: this.selectedResumeProfile.fileName,
          mimeType: this.selectedResumeProfile.mimeType,
          dataUrl: this.selectedResumeProfile.dataUrl,
        },
      };
    }
    const context = await this.buildContext(question, config);
    return (await orchestrator.answerQuestions([question], context))[0];
  }

  /** Load (and cache) the active answer-key dataset for this session. */
  private async getActiveDataset(): Promise<AnswerDataset | undefined> {
    if (!this.datasetLoaded) {
      this.cachedDataset = await pickActiveAnswerKey(this.store);
      this.datasetLoaded = true;
    }
    return this.cachedDataset;
  }

  /** Build the one-per-session answering orchestrator. */
  private async buildOrchestrator(config: SessionConfig): Promise<AnswerOrchestrator> {
    const provider = await this.resolveProvider(config.providerId);
    this.provider = provider;
    if (config.executionMode === 'non-ai') {
      return new AnswerOrchestrator(config);
    }
    return new AnswerOrchestrator(config, provider);
  }

  /**
   * Resolve an LLMProvider for 'ai' / 'hybrid' sessions from the registry.
   * Returns undefined when no provider can be built; per-question failures
   * surface that problem instead of aborting the session.
   */
  private async resolveProvider(providerId?: string): Promise<LLMProvider | undefined> {
    try {
      if (providerId) {
        const saved = await Promise.resolve(this.deps.providerRegistry.getConfig(providerId));
        if (saved) {
          const created = await Promise.resolve(this.deps.providerRegistry.create(saved));
          return created ?? undefined;
        }
        return undefined;
      }
      const created = await Promise.resolve(this.deps.providerRegistry.create());
      return created ?? undefined;
    } catch {
      return undefined;
    }
  }

  /** Manual answer factory (source 'manual', confidence 1). */
  private toManualAnswer(question: NormalizedQuestion, value: string): NormalizedAnswer {
    const answer: NormalizedAnswer = {
      questionId: question.id,
      questionTitle: question.title,
      value,
      source: 'manual',
      confidence: 1,
      explanation: 'Manually provided answer',
    };
    // Map manual values onto real option ids for choice questions so the
    // content adapter can click the right control and validation passes.
    if (question.options && question.options.length > 0) {
      const candidates = value.split(',').map((part) => normalizeText(part));
      const matched = question.options.filter(
        (option) => candidates.includes(normalizeText(option.label)) || option.value === value,
      );
      if (matched.length > 0) {
        answer.optionIds = matched.map((option) => option.id);
      }
    }
    return answer;
  }

  // ---------------------------------------------------------------------------
  // Bookkeeping, state and persistence
  // ---------------------------------------------------------------------------

  /** Record a successful answer; keeps answered/failed counters consistent. */
  private recordSuccess(question: NormalizedQuestion, answer: NormalizedAnswer): void {
    if (this.failedIds.has(question.id)) {
      this.failedIds.delete(question.id);
      this.progress.failedCount = Math.max(0, this.progress.failedCount - 1);
    }
    if (!(question.id in this.answers)) {
      this.progress.answeredCount += 1;
    }
    this.answers[question.id] = answer.fileData ? { ...answer, fileData: undefined } : answer;
    void this.persist().catch(() => undefined);
  }

  /** Record a failed question and broadcast the failure. */
  private recordFailure(question: NormalizedQuestion, answer?: NormalizedAnswer): void {
    if (!this.failedIds.has(question.id)) {
      this.failedIds.add(question.id);
      this.progress.failedCount += 1;
    }
    const safeAnswer = answer?.fileData ? { ...answer, fileData: undefined } : answer;
    this.deps.broadcast({
      type: 'QUESTION_UPDATE',
      payload: safeAnswer ? { question, answer: safeAnswer, status: 'failed' } : { question, status: 'failed' },
    });
    void this.persist().catch(() => undefined);
  }

  /** Transition to a new state, broadcast SESSION_UPDATE and persist. */
  private setState(state: SessionState, message?: string): void {
    if (this.stopRequested) return;
    this.progress.state = state;
    if (message !== undefined) {
      this.progress.message = message;
    }
    this.deps.broadcast({ type: 'SESSION_UPDATE', payload: { ...this.progress } });
    void this.persist().catch(() => undefined);
  }

  /** Terminal success: state 'done' + SESSION_ENDED broadcast. */
  private finishSession(message: string): void {
    if (this.stopRequested) return;
    this.progress.state = 'done';
    this.progress.message = message;
    this.progress.currentQuestionId = undefined;
    void this.persist().catch(() => undefined);
    this.deps.broadcast({ type: 'SESSION_ENDED', payload: { ...this.progress } });
  }

  /** Terminal failure: state 'error' + SESSION_ENDED broadcast. */
  private failSession(message: string): void {
    if (this.stopRequested) return;
    this.progress.state = 'error';
    this.progress.message = message;
    this.progress.currentQuestionId = undefined;
    void this.persist().catch(() => undefined);
    this.deps.broadcast({ type: 'SESSION_ENDED', payload: { ...this.progress } });
  }

  private isTerminal(): boolean {
    return this.progress.state === 'done' || this.progress.state === 'error';
  }

  /** Persist the session snapshot (for recovery after a service-worker restart). */
  private async persist(): Promise<void> {
    if (this.stopRequested || !this.config) return;
    const session: PersistedSession = {
      sessionId: this.sessionId,
      config: this.config,
      progress: { ...this.progress },
      answers: { ...this.answers },
      form: this.form,
    };
    await this.sessionStore.save(session);
  }

  /** Await the pause gate while it exists; returns false when stop was requested. */
  private async waitWhilePaused(): Promise<boolean> {
    while (this.gate && !this.stopRequested) {
      await this.gate;
    }
    return !this.stopRequested;
  }

  /** Resolve (and drop) the pause gate, if any. */
  private releaseGate(): void {
    if (this.gateResolve) {
      const resolve = this.gateResolve;
      this.gate = null;
      this.gateResolve = null;
      resolve();
    } else {
      this.gate = null;
      this.gateResolve = null;
    }
  }

  /** Best-effort GET_FORM_STATE; null when unavailable. */
  private async fetchFormState(): Promise<FormState | null> {
    try {
      const reply = await this.deps.sendTab<{ ok: boolean; state?: FormState; error?: string }>({
        type: 'GET_FORM_STATE',
      });
      if (reply && reply.ok !== false && reply.state) return reply.state;
      return null;
    } catch {
      return null;
    }
  }

  /** Questions of the form section the platform reports as current. */
  private currentQuestions(form: NormalizedForm, state: FormState | null): NormalizedQuestion[] {
    if (form.sections.length === 0) return [];
    const requested = state?.sectionIndex ?? 0;
    const index = Math.max(0, Math.min(requested, form.sections.length - 1));
    return form.sections[index]?.questions ?? [];
  }

  /** Track newly discovered questions and broadcast them as pending. */
  private registerQuestions(questions: NormalizedQuestion[]): void {
    for (const question of questions) {
      if (this.seenIds.has(question.id)) continue;
      this.seenIds.add(question.id);
      this.deps.broadcast({
        type: 'QUESTION_UPDATE',
        payload: { question, status: 'pending' },
      });
    }
    this.progress.totalQuestions = this.seenIds.size;
  }

  /** Find a question by id in the current section, then the whole form. */
  private findQuestion(questionId: string): NormalizedQuestion | undefined {
    const current = this.questions.find((question) => question.id === questionId);
    if (current) return current;
    for (const section of this.form?.sections ?? []) {
      const found = section.questions.find((question) => question.id === questionId);
      if (found) return found;
    }
    return undefined;
  }
}
