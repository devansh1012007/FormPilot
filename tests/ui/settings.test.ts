/**
 * Pure logic tests for the side panel: default session config shape and the
 * panel reducer (component-free, no rendering).
 */
import { describe, expect, it } from 'vitest';
import { makeDefaultSessionConfig, mergeSessionConfig } from '../../src/ui/state/defaults';
import {
  createInitialPanelState,
  panelReducer,
} from '../../src/ui/state/SessionContext';
import type { SessionProgress } from '../../src/shared/messaging';
import type {
  AdapterCapabilities,
  DetectionResult,
  NormalizedAnswer,
  NormalizedForm,
  NormalizedQuestion,
} from '../../src/shared/types';

/** Build a minimal normalized question for tests. */
function makeQuestion(id: string, title: string, type: NormalizedQuestion['type'] = 'short_text'): NormalizedQuestion {
  return {
    id,
    title,
    type,
    required: false,
    locator: { strategy: 'css', selector: `#${id}` },
  };
}

describe('makeDefaultSessionConfig', () => {
  it('returns a complete, well-formed SessionConfig', () => {
    const config = makeDefaultSessionConfig();

    expect(['non-ai', 'ai', 'hybrid']).toContain(config.executionMode);

    expect(config.sources).toEqual({
      answerKey: true,
      memory: true,
      vectorStore: false,
      attachments: false,
      generalKnowledge: true,
    });

    expect(config.navigation).toEqual({
      autoNext: true,
      autoPrevious: 'disabled',
      stopOnUnresolved: true,
      waitForDynamicSections: true,
    });

    expect(config.submission).toEqual({
      mode: 'manual',
      reviewBeforeSubmit: true,
      requireAllAnswered: false,
    });

    expect(['concise', 'normal', 'detailed']).toContain(config.prompt.answerLength);
    expect(typeof config.prompt.global).toBe('string');

    expect(config.confidenceThreshold).toBeGreaterThanOrEqual(0.5);
    expect(config.confidenceThreshold).toBeLessThanOrEqual(1);
    expect(Array.isArray(config.memoryFiles)).toBe(true);
    expect(config.memoryFiles).toHaveLength(0);
  });

  it('returns a fresh object on every call (no shared mutable state)', () => {
    const a = makeDefaultSessionConfig();
    const b = makeDefaultSessionConfig();
    expect(a).not.toBe(b);
    expect(a.sources).not.toBe(b.sources);
    a.sources.memory = false;
    expect(b.sources.memory).toBe(true);
  });
});

describe('mergeSessionConfig', () => {
  it('falls back to defaults for missing input', () => {
    expect(mergeSessionConfig(undefined)).toEqual(makeDefaultSessionConfig());
    expect(mergeSessionConfig(null)).toEqual(makeDefaultSessionConfig());
  });

  it('keeps stored values and fills in missing nested defaults', () => {
    const merged = mergeSessionConfig({
      executionMode: 'ai',
      confidenceThreshold: 0.9,
      sources: { answerKey: false },
    });
    expect(merged.executionMode).toBe('ai');
    expect(merged.confidenceThreshold).toBe(0.9);
    expect(merged.sources.answerKey).toBe(false);
    expect(merged.sources.memory).toBe(true);
    expect(merged.navigation.autoNext).toBe(true);
    expect(merged.submission.mode).toBe('manual');
  });

  it('restores an invalid confidence threshold to the default', () => {
    const merged = mergeSessionConfig({ confidenceThreshold: Number.NaN });
    expect(merged.confidenceThreshold).toBe(makeDefaultSessionConfig().confidenceThreshold);
  });
});

describe('panelReducer', () => {
  it('starts with defaults, no detection and no progress', () => {
    const state = createInitialPanelState();
    expect(state.detection).toBeNull();
    expect(state.progress).toBeNull();
    expect(state.questionOrder).toEqual([]);
    expect(state.questionUpdates).toEqual({});
    expect(state.settings.executionMode).toBe(makeDefaultSessionConfig().executionMode);
    expect(state.formInfo.title).toBeNull();
  });

  it('applies SESSION_UPDATE to progress', () => {
    const state = createInitialPanelState();
    const progress: SessionProgress = {
      sessionId: 's1',
      state: 'running',
      totalQuestions: 4,
      answeredCount: 1,
      failedCount: 0,
    };
    const next = panelReducer(state, { type: 'SESSION_UPDATE', payload: progress });
    expect(next.progress).toEqual(progress);
    expect(next.settings).toBe(state.settings);
  });

  it('applies SESSION_ENDED to progress', () => {
    const state = createInitialPanelState();
    const progress: SessionProgress = {
      sessionId: 's1',
      state: 'done',
      totalQuestions: 4,
      answeredCount: 4,
      failedCount: 0,
    };
    const next = panelReducer(state, { type: 'SESSION_ENDED', payload: progress });
    expect(next.progress?.state).toBe('done');
  });

  it('adds questions in stable insertion order', () => {
    const state = createInitialPanelState();
    const q1 = makeQuestion('q1', 'Full name');
    const q2 = makeQuestion('q2', 'Email', 'email');

    const step1 = panelReducer(state, { type: 'QUESTION_UPDATE', payload: { question: q1, status: 'pending' } });
    expect(step1.questionOrder).toEqual(['q1']);
    expect(step1.questionUpdates.q1?.status).toBe('pending');
    expect(step1.questionUpdates.q1?.answer).toBeUndefined();

    const step2 = panelReducer(step1, { type: 'QUESTION_UPDATE', payload: { question: q2, status: 'pending' } });
    expect(step2.questionOrder).toEqual(['q1', 'q2']);

    const step3 = panelReducer(step2, { type: 'QUESTION_UPDATE', payload: { question: q1, status: 'pending' } });
    expect(step3.questionOrder).toEqual(['q1', 'q2']);
  });

  it('stores answers on QUESTION_UPDATE and keeps them on status-only updates', () => {
    const state = createInitialPanelState();
    const question = makeQuestion('q1', 'Full name');
    const answer: NormalizedAnswer = {
      questionId: 'q1',
      questionTitle: 'Full name',
      value: 'Ada Lovelace',
      source: 'answer_key',
      confidence: 0.92,
    };

    const withAnswer = panelReducer(state, {
      type: 'QUESTION_UPDATE',
      payload: { question, answer, status: 'answered' },
    });
    expect(withAnswer.questionUpdates.q1?.answer?.value).toBe('Ada Lovelace');
    expect(withAnswer.questionUpdates.q1?.status).toBe('answered');

    const statusOnly = panelReducer(withAnswer, {
      type: 'QUESTION_UPDATE',
      payload: { question, status: 'review' },
    });
    expect(statusOnly.questionUpdates.q1?.status).toBe('review');
    expect(statusOnly.questionUpdates.q1?.answer?.value).toBe('Ada Lovelace');
  });

  it('derives form info from a detection result and normalized form', () => {
    const state = createInitialPanelState();
    const detection: DetectionResult = {
      detected: true,
      confidence: 0.87,
      platform: 'google-forms',
    };
    const capabilities: AdapterCapabilities = {
      navigation: true,
      previousNavigation: true,
      conditionalQuestions: false,
      fileUpload: false,
      submission: true,
      validation: true,
      imageQuestions: false,
      dynamicQuestions: false,
    };
    const form: NormalizedForm = {
      id: 'f1',
      platform: 'google-forms',
      url: 'https://example.com/form',
      title: 'Team survey',
      sections: [
        { id: 'sec1', title: 'About you', questions: [makeQuestion('q1', 'Name'), makeQuestion('q2', 'Email', 'email')] },
        { id: 'sec2', title: 'Team', questions: [makeQuestion('q3', 'Role')] },
      ],
      capabilities,
    };

    const next = panelReducer(state, { type: 'SET_DETECTION', detection, form });
    expect(next.detection).toEqual(detection);
    expect(next.formInfo.title).toBe('Team survey');
    expect(next.formInfo.sectionTitle).toBe('About you');
    expect(next.formInfo.questionCount).toBe(3);
    expect(next.formInfo.capabilities).toEqual(capabilities);
    expect(next.formInfo.adapterVersion).toBe('google-forms adapter');
  });

  it('patches settings shallowly without touching other fields', () => {
    const state = createInitialPanelState();
    const next = panelReducer(state, { type: 'PATCH_SETTINGS', patch: { executionMode: 'non-ai' } });
    expect(next.settings.executionMode).toBe('non-ai');
    expect(next.settings.sources).toBe(state.settings.sources);
  });

  it('resets session data on RESET_SESSION', () => {
    const base = createInitialPanelState();
    const withQuestion = panelReducer(base, {
      type: 'QUESTION_UPDATE',
      payload: { question: makeQuestion('q1', 'Name'), status: 'pending' },
    });
    const withProgress = panelReducer(withQuestion, {
      type: 'SESSION_UPDATE',
      payload: { sessionId: 's1', state: 'running', totalQuestions: 1, answeredCount: 0, failedCount: 0 },
    });
    const reset = panelReducer(withProgress, { type: 'RESET_SESSION' });
    expect(reset.progress).toBeNull();
    expect(reset.questionOrder).toEqual([]);
    expect(reset.questionUpdates).toEqual({});
    expect(reset.settings).toBe(withProgress.settings);
  });
});
