/**
 * Core domain types for FormPilot's universal form model.
 *
 * These contracts are shared by the platform adapters, the answering engine,
 * the inference providers, the knowledge layer, the background session
 * orchestrator and the side panel UI. The answer engine never needs to know
 * which platform a question originated from; everything is normalized here.
 */

// ---------------------------------------------------------------------------
// Questions and forms
// ---------------------------------------------------------------------------

/** Question types normalized across all supported form platforms. */
export type QuestionType =
  | 'single_choice'
  | 'multiple_choice'
  | 'dropdown'
  | 'short_text'
  | 'long_text'
  | 'email'
  | 'phone'
  | 'number'
  | 'date'
  | 'time'
  | 'url'
  | 'linear_scale'
  | 'rating'
  | 'ranking'
  | 'likert'
  | 'single_choice_grid'
  | 'multiple_choice_grid'
  | 'file_upload'
  | 'address'
  | 'unknown';

/** A selectable option of a choice question. */
export interface FormOption {
  id: string;
  label: string;
  value?: string;
}

/** Value constraints a filled answer must satisfy. */
export interface QuestionConstraints {
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  pattern?: string;
}

/**
 * How to locate the interactive control for a question in the live DOM.
 * Adapters keep platform-specific knowledge here so the answering engine can
 * stay platform-independent.
 */
export interface FieldLocator {
  strategy: 'css' | 'xpath' | 'aria' | 'adapter' | 'custom';
  selector?: string;
  role?: string;
  name?: string;
  index?: number;
  metadata?: Record<string, unknown>;
}

/** A normalized question, independent of the originating platform. */
export interface NormalizedQuestion {
  id: string;
  title: string;
  description?: string;
  type: QuestionType;
  required: boolean;
  options?: FormOption[];
  constraints?: QuestionConstraints;
  locator: FieldLocator;
  /** Platform-specific metadata (e.g. Google Forms data-item-id, image URLs). */
  metadata?: Record<string, unknown>;
}

/** A section / page of a form. */
export interface FormSection {
  id: string;
  title?: string;
  questions: NormalizedQuestion[];
}

/** What a platform adapter can do on the target platform. */
export interface AdapterCapabilities {
  navigation: boolean;
  previousNavigation: boolean;
  conditionalQuestions: boolean;
  fileUpload: boolean;
  submission: boolean;
  validation: boolean;
  imageQuestions: boolean;
  dynamicQuestions: boolean;
}

/** The universal form model all platforms normalize into. */
export interface NormalizedForm {
  id: string;
  platform: string;
  url: string;
  title?: string;
  description?: string;
  sections: FormSection[];
  capabilities: AdapterCapabilities;
}

// ---------------------------------------------------------------------------
// Operation results
// ---------------------------------------------------------------------------

export interface FillResult {
  questionId: string;
  success: boolean;
  /** True when the adapter re-read the DOM and confirmed the value stuck. */
  verified?: boolean;
  message?: string;
}

export interface ValidationResult {
  questionId: string;
  valid: boolean;
  message?: string;
}

export interface NavigationResult {
  success: boolean;
  message?: string;
  formChanged?: boolean;
}

export interface SubmissionResult {
  success: boolean;
  message?: string;
  confirmedUrl?: string;
}

export interface DetectionResult {
  detected: boolean;
  /** 0..1. Platform adapters must exceed the registry threshold to take over. */
  confidence: number;
  platform: string;
  adapterId?: string;
  formTitle?: string;
  details?: string;
}

/** A locally stored resume profile. The original file is retained for upload controls. */
export interface ResumeProfile {
  id: string;
  name: string;
  targetRole: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  text: string;
  createdAt: number;
  updatedAt: number;
}

/** Read-only page context extracted from visible document content. */
export interface PageContext {
  url: string;
  hostname: string;
  title: string;
  description: string;
  visibleText: string;
  isJobApplication: boolean;
}

/** A user-attention event detected on a page. */
export interface AttentionNotice {
  id: string;
  kind: 'captcha' | 'login' | 'verification';
  title: string;
  message: string;
  url: string;
  createdAt: number;
}

/** Snapshot of the current interactive state of a form. */
export interface FormState {
  sectionIndex: number;
  totalSections: number;
  currentSectionTitle?: string;
  answeredCount: number;
  requiredRemaining: number;
  canGoNext: boolean;
  canGoPrevious: boolean;
  canSubmit: boolean;
}

/** Context handed to adapters; keeps DOM access behind an abstraction for tests. */
export interface BrowserContext {
  url: string;
  getDocument(): Document | null;
  sendMessage?(message: unknown): void;
}

// ---------------------------------------------------------------------------
// Answers
// ---------------------------------------------------------------------------

export type AnswerSourceType =
  | 'answer_key'
  | 'memory'
  | 'vector_store'
  | 'attachment'
  | 'ai_knowledge'
  | 'manual';

/** One entry of an ingested answer key (question text -> acceptable answers). */
export interface AnswerKeyEntry {
  questionText: string;
  /** Pre-normalized question text for cheap matching. */
  normalizedQuestionText: string;
  /** Acceptable answer texts; the first one is the primary answer. */
  answers: string[];
  source: string;
  metadata?: Record<string, unknown>;
}

/** A parsed answer key in the unified internal representation. */
export interface AnswerDataset {
  entries: AnswerKeyEntry[];
  source: string;
  format: 'json' | 'markdown' | 'yaml' | 'csv' | 'txt' | 'key-value';
}

/** A persistent user memory fact extracted from a Markdown memory file. */
export interface MemorySnippet {
  file: string;
  key: string;
  value: string;
}

/** A retrieved chunk of knowledge with source attribution. */
export interface RetrievedChunk {
  source: string;
  text: string;
  score: number;
}

/** Context available to the answering engine for one question. */
export interface AnswerContext {
  memorySnippets: MemorySnippet[];
  retrievedChunks: RetrievedChunk[];
  answerDataset?: AnswerDataset;
}

/** The normalized answer produced by the answering engine. */
export interface NormalizedAnswer {
  questionId: string;
  questionTitle: string;
  /** Answer value; string[] for multi-select/grid types, number for scales. */
  value: string | string[] | number | null;
  optionIds?: string[];
  source: AnswerSourceType;
  sourceRef?: string;
  /** 0..1 confidence as computed by the confidence engine. */
  confidence: number;
  explanation?: string;
  needsReview?: boolean;
  error?: string;
  /** Ephemeral payload used only when assigning a user-selected file input. */
  fileData?: { fileName: string; mimeType: string; dataUrl: string };
}

// ---------------------------------------------------------------------------
// Inference providers
// ---------------------------------------------------------------------------

export type ProviderType =
  | 'openai'
  | 'openrouter'
  | 'openai-compatible'
  | 'gemini'
  | 'anthropic'
  | 'ollama'
  | 'lmstudio'
  | 'llamacpp'
  | 'vllm';

export interface ChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
  /** Optional base64-encoded images for vision-capable models. */
  images?: string[];
}

export interface ChatRequest {
  messages: ChatMessage[];
  temperature?: number;
  maxTokens?: number;
  /** Ask the provider for a JSON-constrained response when supported. */
  json?: boolean;
  jsonSchema?: Record<string, unknown>;
}

export interface ChatResult {
  text: string;
  model: string;
  usage?: { promptTokens?: number; completionTokens?: number };
}

export interface ProviderCapabilities {
  text: boolean;
  vision: boolean;
  embeddings: boolean;
  structuredOutput: boolean;
}

/** A configured inference provider instance (cloud or local). */
export interface LLMProvider {
  id: string;
  name: string;
  capabilities: ProviderCapabilities;
  chat(request: ChatRequest): Promise<ChatResult>;
  embed?(texts: string[]): Promise<number[][]>;
  testConnection(): Promise<{ ok: boolean; message: string }>;
}

/** Persisted provider configuration (stored locally via chrome.storage). */
export interface ProviderConfig {
  id: string;
  type: ProviderType;
  label?: string;
  baseUrl?: string;
  apiKey?: string;
  model: string;
  embeddingModel?: string;
  timeoutMs?: number;
  maxRetries?: number;
}

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

/** Minimal persistence abstraction (chrome.storage.local in production). */
export interface KeyValueStore {
  get<T>(key: string): Promise<T | undefined>;
  set<T>(key: string, value: T): Promise<void>;
  remove(key: string): Promise<void>;
  keys(prefix?: string): Promise<string[]>;
}
