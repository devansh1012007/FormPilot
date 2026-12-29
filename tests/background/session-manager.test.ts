import { describe, expect, it } from 'vitest';
import { pickActiveAnswerKey, SessionManager } from '../../src/background/session-manager';
import type { SessionManagerDeps } from '../../src/background/session-manager';
import type { ProviderRegistry } from '../../src/providers';
import type { ExtensionMessage, SessionConfig, SessionProgress } from '../../src/shared/messaging';
import type { NormalizedQuestion } from '../../src/shared/types';
import {
  BroadcastCollector,
  FakeContentScript,
  FakeKeyValueStore,
  makeConfig,
  makeForm,
  makeQuestion,
  singleSectionState,
  sleep,
  storeAnswerKey,
  waitFor,
} from './helpers';

type SessionUpdateMessage = Extract<ExtensionMessage, { type: 'SESSION_UPDATE' }>;
type SessionEndedMessage = Extract<ExtensionMessage, { type: 'SESSION_ENDED' }>;

/** Last element of an array (ES2021-safe alternative to Array.prototype.at). */
function last<T>(items: T[]): T | undefined {
  return items[items.length - 1];
}

/** Choice question with option ids equal to their labels. */
const colorQuestion: NormalizedQuestion = makeQuestion('q-color', {
  title: 'What is your favorite color?',
  type: 'single_choice',
  required: true,
  options: [
    { id: 'Blue', label: 'Blue' },
    { id: 'Red', label: 'Red' },
    { id: 'Green', label: 'Green' },
  ],
});

const nameQuestion: NormalizedQuestion = makeQuestion('q-name', {
  title: 'Full name',
  required: true,
});

/** The fake registry is unused in non-ai sessions. */
const fakeProviderRegistry = {
  getConfig: () => undefined,
  listConfigs: () => [],
  saveConfig: () => undefined,
  deleteConfig: () => undefined,
  create: () => undefined,
  testProvider: () => Promise.resolve({ ok: true, message: 'unused' }),
} as unknown as ProviderRegistry;

interface HarnessOptions {
  form?: ReturnType<typeof makeForm>;
  formState?: ReturnType<typeof singleSectionState>;
  fillMode?: Record<string, 'ok' | 'fail' | 'unverified'>;
  fillDelayMs?: number;
  navigateFails?: boolean;
  detectCaptcha?: () => boolean;
}

function createHarness(options: HarnessOptions = {}) {
  const store = new FakeKeyValueStore();
  const content = new FakeContentScript({
    form: options.form ?? makeForm([[colorQuestion, nameQuestion]]),
    formState: options.formState ?? singleSectionState(),
    fillMode: options.fillMode,
    fillDelayMs: options.fillDelayMs,
    navigateFails: options.navigateFails,
  });
  const collector = new BroadcastCollector();
  const deps: SessionManagerDeps = {
    tabId: 1,
    sendTab: content.sendTab,
    broadcast: collector.broadcast,
    store,
    providerRegistry: fakeProviderRegistry,
    detectCaptcha: options.detectCaptcha,
  };
  const manager = new SessionManager(deps);
  return { store, content, collector, manager };
}

/** Seed the answer key covering both fixture questions. */
async function seedAnswerKey(store: FakeKeyValueStore): Promise<void> {
  await storeAnswerKey(store, 'test', [
    { questionText: 'What is your favorite color?', answers: ['Blue'] },
    { questionText: 'Full name', answers: ['Jane Doe'] },
  ]);
}

/** Answered statuses of one question from the collected broadcasts. */
function statusesOf(collector: BroadcastCollector, questionId: string): string[] {
  return collector
    .questionStatuses()
    .filter((entry) => entry.id === questionId)
    .map((entry) => entry.status);
}

function autoNextNavigation(stopOnUnresolved = false): SessionConfig['navigation'] {
  return {
    autoNext: true,
    autoPrevious: 'disabled',
    stopOnUnresolved,
    waitForDynamicSections: false,
  };
}

describe('SessionManager happy path (non-ai + answer key, manual submission)', () => {
  it('answers, fills and records every question and never auto-submits', async () => {
    const { store, content, collector, manager } = createHarness();
    await seedAnswerKey(store);

    await manager.start(makeConfig());

    const progress = manager.getProgress();
    expect(progress.state).toBe('awaiting_review');
    expect(progress.totalQuestions).toBe(2);
    expect(progress.answeredCount).toBe(2);
    expect(progress.failedCount).toBe(0);
    expect(progress.sessionId).toMatch(/^session_/);

    // Answers recorded for both questions.
    expect(manager.answers['q-color']).toBeDefined();
    expect(manager.answers['q-name']).toBeDefined();
    expect(String(manager.answers['q-name'].value).toLowerCase()).toContain('jane');

    // Fills happened in section order.
    expect(content.fillPayloads().map((fill) => fill.questionId)).toEqual(['q-color', 'q-name']);

    // SESSION_UPDATE broadcasts carry the growing answeredCount.
    const updates = collector.of('SESSION_UPDATE') as SessionUpdateMessage[];
    expect(updates.length).toBeGreaterThan(0);
    expect(updates.some((m) => m.payload.answeredCount === 1)).toBe(true);
    expect(updates.some((m) => m.payload.answeredCount === 2)).toBe(true);

    // QUESTION_UPDATE: pending for both questions, then answered (or review),
    // never failed.
    const statuses = collector.questionStatuses();
    expect(statuses).toContainEqual({ id: 'q-color', status: 'pending' });
    expect(statuses).toContainEqual({ id: 'q-name', status: 'pending' });
    for (const questionId of ['q-color', 'q-name']) {
      const finalStatus = last(statusesOf(collector, questionId));
      expect(['answered', 'review']).toContain(finalStatus);
    }
    expect(statuses.filter((entry) => entry.status === 'failed')).toHaveLength(0);

    // Manual submission mode: the form is never submitted automatically.
    expect(content.sentOf('SUBMIT_FORM')).toHaveLength(0);
    expect(content.sentOf('DETECT_FORM')).toHaveLength(1);
    expect(content.sentOf('EXTRACT_FORM')).toHaveLength(1);
    expect(collector.of('SESSION_ENDED')).toHaveLength(0);
  });
});

describe('SessionManager failures and controls', () => {
  it('marks a failed fill as failed and continues when stopOnUnresolved is false', async () => {
    const { store, content, collector, manager } = createHarness({
      fillMode: { 'q-color': 'fail' },
    });
    await seedAnswerKey(store);

    await manager.start(makeConfig());

    const progress = manager.getProgress();
    expect(progress.state).toBe('awaiting_review');
    expect(progress.answeredCount).toBe(1);
    expect(progress.failedCount).toBe(1);
    expect(collector.questionStatuses()).toContainEqual({ id: 'q-color', status: 'failed' });
    // One fill attempt for the failed question (no retry for success:false),
    // then the next question is still processed.
    expect(content.fillPayloads().map((fill) => fill.questionId)).toEqual(['q-color', 'q-name']);
    expect(content.sentOf('SUBMIT_FORM')).toHaveLength(0);
  });

  it('stops at an unresolved required question when stopOnUnresolved is true', async () => {
    const { store, content, manager } = createHarness({
      fillMode: { 'q-color': 'fail' },
    });
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        navigation: {
          autoNext: false,
          autoPrevious: 'disabled',
          stopOnUnresolved: true,
          waitForDynamicSections: false,
        },
      }),
    );

    const progress = manager.getProgress();
    expect(progress.state).toBe('awaiting_review');
    expect(progress.message).toMatch(/unresolved required question/i);
    expect(progress.answeredCount).toBe(0);
    expect(progress.failedCount).toBe(1);
    // The second question was never attempted.
    expect(content.fillPayloads().map((fill) => fill.questionId)).toEqual(['q-color']);
  });

  it('fails the session with SESSION_ENDED when no form is detected', async () => {
    const { store, content, collector, manager } = createHarness();
    content.detection = { detected: false, confidence: 0.1, platform: 'none' };
    await seedAnswerKey(store);

    await manager.start(makeConfig());

    expect(manager.getProgress().state).toBe('error');
    expect(manager.getProgress().message).toMatch(/no supported form/i);
    const ended = collector.of('SESSION_ENDED') as SessionEndedMessage[];
    expect(ended).toHaveLength(1);
    expect(ended[0].payload.state).toBe('error');
    expect(content.sentOf('EXTRACT_FORM')).toHaveLength(0);
    expect(content.sentOf('FILL_FIELD')).toHaveLength(0);
  });

  it('retries an unverified fill exactly once', async () => {
    const { store, content, manager } = createHarness({
      fillMode: { 'q-color': 'unverified' },
    });
    await seedAnswerKey(store);

    await manager.start(makeConfig());

    expect(manager.getProgress().answeredCount).toBe(2);
    expect(manager.getProgress().failedCount).toBe(0);
    expect(content.fillPayloads().map((fill) => fill.questionId)).toEqual([
      'q-color',
      'q-color',
      'q-name',
    ]);
  });

  it('halts between questions while paused and continues on resume', async () => {
    const { store, content, manager } = createHarness({ fillDelayMs: 40 });
    await seedAnswerKey(store);

    const started = manager.start(makeConfig());
    await waitFor(() => content.sentOf('FILL_FIELD').length === 1);

    manager.pause();
    expect(manager.getProgress().state).toBe('paused');

    // The in-flight question completes, then the loop halts at the gate.
    await sleep(80);
    expect(content.sentOf('FILL_FIELD')).toHaveLength(1);

    manager.resume();
    expect(manager.getProgress().state).toBe('running');
    await started;

    expect(manager.getProgress().answeredCount).toBe(2);
    expect(content.fillPayloads().map((fill) => fill.questionId)).toEqual(['q-color', 'q-name']);
  });

  it('stop() terminates the run and broadcasts SESSION_ENDED', async () => {
    const { store, content, collector, manager } = createHarness({ fillDelayMs: 40 });
    await seedAnswerKey(store);

    const started = manager.start(makeConfig());
    await waitFor(() => content.sentOf('FILL_FIELD').length === 1);

    manager.stop();
    expect(manager.getProgress().state).toBe('done');
    expect(manager.getProgress().message).toMatch(/stopped/i);
    expect(collector.of('SESSION_ENDED')).toHaveLength(1);

    await started;
    await sleep(80);
    // The second question is never attempted after stop.
    expect(content.sentOf('FILL_FIELD')).toHaveLength(1);
    expect(manager.getProgress().answeredCount).toBe(1);
  });
});

describe('SessionManager submission modes', () => {
  it('submits automatically in automatic mode when preflight allows', async () => {
    const { store, content, collector, manager } = createHarness();
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        submission: { mode: 'automatic', reviewBeforeSubmit: false, requireAllAnswered: true },
      }),
    );

    expect(manager.getProgress().state).toBe('done');
    expect(content.submitCount).toBe(1);
    const ended = collector.of('SESSION_ENDED') as SessionEndedMessage[];
    expect(ended).toHaveLength(1);
    expect(ended[0].payload.state).toBe('done');
  });

  it('refuses automatic submission and errors out when captcha is detected', async () => {
    const { store, content, collector, manager } = createHarness({
      detectCaptcha: () => true,
    });
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        submission: { mode: 'automatic', reviewBeforeSubmit: false, requireAllAnswered: false },
      }),
    );

    expect(manager.getProgress().state).toBe('error');
    expect(manager.getProgress().message).toMatch(/captcha/i);
    expect(content.submitCount).toBe(0);
    expect(collector.of('SESSION_ENDED')).toHaveLength(1);
  });

  it('parks in awaiting_review when required questions remain before automatic submit', async () => {
    const { store, content, manager } = createHarness({
      formState: singleSectionState({ requiredRemaining: 1 }),
    });
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        submission: { mode: 'automatic', reviewBeforeSubmit: false, requireAllAnswered: true },
      }),
    );

    expect(manager.getProgress().state).toBe('awaiting_review');
    expect(manager.getProgress().message).toMatch(/required question/i);
    expect(content.submitCount).toBe(0);
  });
});

describe('SessionManager stop during startup', () => {
  it('does not continue into form extraction when stopped during detection', async () => {
    const store = new FakeKeyValueStore();
    const content = new FakeContentScript({
      form: makeForm([[colorQuestion, nameQuestion]]),
      formState: singleSectionState(),
    });
    const collector = new BroadcastCollector();
    let releaseDetection: (() => void) | undefined;

    const deps: SessionManagerDeps = {
      tabId: 1,
      sendTab: <T>(message: unknown): Promise<T> => {
        if ((message as ExtensionMessage).type === 'DETECT_FORM') {
          return new Promise<T>((resolve) => {
            releaseDetection = () => resolve({
              ok: true,
              detection: { detected: true, confidence: 0.95, platform: 'test' },
            } as T);
          });
        }
        return content.sendTab<T>(message);
      },
      broadcast: collector.broadcast,
      store,
      providerRegistry: fakeProviderRegistry,
    };
    const manager = new SessionManager(deps);

    const started = manager.start(makeConfig());
    await waitFor(() => releaseDetection !== undefined);

    expect(manager.getProgress().state).toBe('detecting');
    manager.stop();
    releaseDetection?.();
    await started;

    expect(manager.getProgress().state).toBe('done');
    expect(manager.getProgress().message).toMatch(/stopped/i);
    expect(content.extractCount).toBe(0);
    expect(content.sentOf('FILL_FIELD')).toHaveLength(0);
    expect(collector.of('SESSION_ENDED')).toHaveLength(1);
  });
});

describe('SessionManager section navigation', () => {
  it('navigates to the next section when autoNext is enabled', async () => {
    const { store, content, collector, manager } = createHarness({
      form: makeForm([[colorQuestion]]),
      formState: singleSectionState({
        sectionIndex: 0,
        totalSections: 2,
        canGoNext: true,
        canSubmit: false,
      }),
    });
    // The next section's form appears after the navigation click.
    content.onNavigate = () => {
      content.form = makeForm([[nameQuestion]]);
      content.formState = singleSectionState({ sectionIndex: 1, canGoNext: false, canSubmit: true });
    };
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        navigation: autoNextNavigation(),
        submission: { mode: 'automatic', reviewBeforeSubmit: true, requireAllAnswered: false },
      }),
    );

    // NAVIGATE once, EXTRACT_FORM at start plus once after navigation.
    expect(content.navigateCount).toBe(1);
    expect(content.extractCount).toBe(2);
    expect(content.sentOf('NAVIGATE')).toHaveLength(1);

    const progress = manager.getProgress();
    expect(progress.answeredCount).toBe(2);
    expect(progress.totalQuestions).toBe(2);

    const statuses = collector.questionStatuses();
    expect(statuses).toContainEqual({ id: 'q-color', status: 'pending' });
    expect(statuses).toContainEqual({ id: 'q-name', status: 'pending' });
    expect(last(statusesOf(collector, 'q-name'))).not.toBe('pending');

    // reviewBeforeSubmit: the session parks for review and never submits.
    expect(content.submitCount).toBe(0);
    expect(manager.getProgress().state).toBe('awaiting_review');
  });

  it('fails the session when navigation is rejected', async () => {
    const { store, content, collector, manager } = createHarness({
      form: makeForm([[colorQuestion]]),
      formState: singleSectionState({ canGoNext: true, canSubmit: false }),
      navigateFails: true,
    });
    await seedAnswerKey(store);

    await manager.start(
      makeConfig({
        navigation: autoNextNavigation(),
        submission: { mode: 'automatic', reviewBeforeSubmit: true, requireAllAnswered: false },
      }),
    );

    expect(manager.getProgress().state).toBe('error');
    expect(manager.getProgress().message).toMatch(/navigation failed/i);
    expect(collector.of('SESSION_ENDED')).toHaveLength(1);
  });
});

describe('SessionManager.retry', () => {
  it('fills a manual answer (source manual, confidence 1)', async () => {
    const { store, content, collector, manager } = createHarness();
    await seedAnswerKey(store);
    await manager.start(makeConfig());
    const fillsBefore = content.fillPayloads().length;

    await manager.retry('q-name', 'Manual Name');

    const answer = manager.answers['q-name'];
    expect(answer?.value).toBe('Manual Name');
    expect(answer?.source).toBe('manual');
    expect(answer?.confidence).toBe(1);

    expect(content.fillPayloads()).toHaveLength(fillsBefore + 1);
    expect(last(content.fillPayloads())?.questionId).toBe('q-name');
    expect(collector.questionStatuses()).toContainEqual({ id: 'q-name', status: 'manual' });
    // Manual retries never auto-submit.
    expect(content.submitCount).toBe(0);
  });

  it('re-runs the answering engine when no manual value is given', async () => {
    const { store, content, manager } = createHarness();
    await seedAnswerKey(store);
    await manager.start(makeConfig());

    await manager.retry('q-color');

    const colorFills = content.fillPayloads().filter((fill) => fill.questionId === 'q-color');
    expect(colorFills).toHaveLength(2);
    expect(manager.getProgress().answeredCount).toBe(2);
    expect(manager.answers['q-color']).toBeDefined();
  });

  it('maps a manual choice answer onto real option ids', async () => {
    const { store, content, manager } = createHarness();
    await seedAnswerKey(store);
    await manager.start(makeConfig());

    await manager.retry('q-color', 'Green');

    const answer = manager.answers['q-color'];
    expect(answer?.optionIds).toEqual(['Green']);
    expect(last(content.fillPayloads())?.questionId).toBe('q-color');
  });

  it('rejects for an unknown question', async () => {
    const { store, manager } = createHarness();
    await seedAnswerKey(store);
    await manager.start(makeConfig());

    await expect(manager.retry('missing-question', 'x')).rejects.toThrow(/unknown question/i);
  });
});

describe('pickActiveAnswerKey', () => {
  it('returns undefined when no answer key is stored', async () => {
    const store = new FakeKeyValueStore();
    expect(await pickActiveAnswerKey(store)).toBeUndefined();
  });

  it('returns the single stored dataset as-is', async () => {
    const store = new FakeKeyValueStore();
    await storeAnswerKey(store, 'only', [{ questionText: 'Full name', answers: ['Jane'] }]);

    const dataset = await pickActiveAnswerKey(store);
    expect(dataset?.source).toBe('only');
    expect(dataset?.entries).toHaveLength(1);
  });

  it('merges entries from all stored keys when several exist', async () => {
    const store = new FakeKeyValueStore();
    await storeAnswerKey(store, 'a', [{ questionText: 'Q1', answers: ['x'] }]);
    await storeAnswerKey(store, 'b', [
      { questionText: 'Q2', answers: ['y'] },
      { questionText: 'Q3', answers: ['z'] },
    ]);

    const dataset = await pickActiveAnswerKey(store);
    expect(dataset?.entries).toHaveLength(3);
    expect(dataset?.source).toBe('merged:answerKeys');
  });

  it('skips corrupt entries without a dataset', async () => {
    const store = new FakeKeyValueStore();
    await store.set('answerKeys/broken', { name: 'broken' });
    await storeAnswerKey(store, 'good', [{ questionText: 'Q1', answers: ['x'] }]);

    const dataset = await pickActiveAnswerKey(store);
    expect(dataset?.entries).toHaveLength(1);
  });
});

describe('SessionManager.getProgress', () => {
  it('returns a snapshot that cannot be mutated through the manager', () => {
    const { manager } = createHarness();
    const first = manager.getProgress();
    first.answeredCount = 99;
    expect(manager.getProgress().answeredCount).toBe(0);
    expect(manager.getProgress().state).toBe('idle');
  });
});
