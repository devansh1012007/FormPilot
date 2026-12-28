/**
 * Default session configuration and merge helpers for the side panel.
 * Kept component-free so it can be unit tested in isolation.
 */
import type {
  AnswerSourcesConfig,
  NavigationConfig,
  PromptConfig,
  SessionConfig,
  SubmissionConfig,
} from '../../shared/messaging';

/** A possibly partial session config as persisted to storage. */
export interface StorableSessionConfig {
  executionMode?: SessionConfig['executionMode'];
  sources?: Partial<AnswerSourcesConfig>;
  providerId?: string;
  model?: string;
  prompt?: Partial<PromptConfig>;
  navigation?: Partial<NavigationConfig>;
  submission?: Partial<SubmissionConfig>;
  confidenceThreshold?: number;
  memoryFiles?: string[];
  jobApplication?: Partial<SessionConfig['jobApplication']>;
}

/**
 * Build a fresh default session configuration.
 *
 * Defaults: hybrid execution, answer key + memory + general AI knowledge
 * enabled, auto navigation with stop-on-unresolved, manual submission with
 * review, and a 0.75 confidence threshold.
 */
export function makeDefaultSessionConfig(): SessionConfig {
  return {
    executionMode: 'hybrid',
    sources: {
      answerKey: true,
      memory: true,
      vectorStore: false,
      attachments: false,
      generalKnowledge: true,
    },
    prompt: {
      global: '',
      perForm: '',
      formatting: '',
      language: '',
      tone: '',
      answerLength: 'normal',
    },
    navigation: {
      autoNext: true,
      autoPrevious: 'disabled',
      stopOnUnresolved: true,
      waitForDynamicSections: true,
    },
    submission: {
      mode: 'manual',
      reviewBeforeSubmit: true,
      requireAllAnswered: false,
    },
    confidenceThreshold: 0.75,
    memoryFiles: [],
    jobApplication: {
      enabled: false,
      autoSelectResume: true,
      requireManualReview: true,
    },
  };
}

/**
 * Merge a (possibly partial or stale) persisted session config over the
 * defaults. Nested objects are merged one level deep so that new fields
 * added in newer versions fall back to their defaults. Invalid confidence
 * thresholds are restored to the default.
 */
export function mergeSessionConfig(stored: StorableSessionConfig | undefined | null): SessionConfig {
  const defaults = makeDefaultSessionConfig();
  if (!stored || typeof stored !== 'object') {
    return defaults;
  }
  const merged: SessionConfig = {
    ...defaults,
    ...stored,
    sources: { ...defaults.sources, ...(stored.sources ?? {}) },
    prompt: { ...defaults.prompt, ...(stored.prompt ?? {}) },
    navigation: { ...defaults.navigation, ...(stored.navigation ?? {}) },
    submission: { ...defaults.submission, ...(stored.submission ?? {}) },
    memoryFiles: Array.isArray(stored.memoryFiles) ? [...stored.memoryFiles] : [],
    jobApplication: {
      enabled: stored.jobApplication?.enabled ?? defaults.jobApplication?.enabled ?? false,
      autoSelectResume: stored.jobApplication?.autoSelectResume ?? defaults.jobApplication?.autoSelectResume ?? true,
      requireManualReview: stored.jobApplication?.requireManualReview ?? defaults.jobApplication?.requireManualReview ?? true,
    },
  };
  if (typeof merged.confidenceThreshold !== 'number' || Number.isNaN(merged.confidenceThreshold)) {
    merged.confidenceThreshold = defaults.confidenceThreshold;
  }
  return merged;
}
