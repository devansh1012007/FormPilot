import { describe, expect, it } from 'vitest';
import { AnswerOrchestrator } from '../../src/answering';
import type {
  AnswerContext,
  AnswerDataset,
  AnswerKeyEntry,
  ChatRequest,
  ChatResult,
  LLMProvider,
  NormalizedQuestion,
} from '../../src/shared/types';
import type { SessionConfig } from '../../src/shared/messaging';
import { normalizeText } from '../../src/shared/utils';

class FakeProvider implements LLMProvider {
  readonly id = 'fake';
  readonly name = 'Fake Provider';
  readonly capabilities = { text: true, vision: false, embeddings: false, structuredOutput: true };
  readonly calls: ChatRequest[] = [];

  constructor(private readonly responseText: string) {}

  async chat(request: ChatRequest): Promise<ChatResult> {
    this.calls.push(request);
    return { text: this.responseText, model: 'fake-model' };
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    return { ok: true, message: 'ok' };
  }
}

function sessionConfig(overrides: Partial<SessionConfig> = {}): SessionConfig {
  return {
    executionMode: 'non-ai',
    sources: { answerKey: true, memory: true, vectorStore: true, attachments: true, generalKnowledge: true },
    prompt: {},
    navigation: { autoNext: true, autoPrevious: 'disabled', stopOnUnresolved: false, waitForDynamicSections: false },
    submission: { mode: 'manual', reviewBeforeSubmit: true, requireAllAnswered: false },
    confidenceThreshold: 0.7,
    memoryFiles: [],
    ...overrides,
  };
}

function makeQuestions(): NormalizedQuestion[] {
  return [
    {
      id: 'q1',
      title: 'What is your favorite color?',
      type: 'single_choice',
      required: true,
      locator: { strategy: 'css', selector: '#q1' },
      options: [
        { id: 'opt-red', label: 'Red' },
        { id: 'opt-blue', label: 'Blue' },
      ],
    },
    {
      id: 'q2',
      title: 'What is your email address?',
      type: 'email',
      required: false,
      locator: { strategy: 'css', selector: '#q2' },
    },
    {
      id: 'q3',
      title: 'What is your dream job?',
      type: 'short_text',
      required: false,
      locator: { strategy: 'css', selector: '#q3' },
    },
  ];
}

function makeContext(): AnswerContext {
  const entry: AnswerKeyEntry = {
    questionText: 'What is your favorite color?',
    normalizedQuestionText: normalizeText('What is your favorite color?'),
    answers: ['Blue'],
    source: 'key.json',
  };
  const dataset: AnswerDataset = { entries: [entry], source: 'key.json', format: 'json' };
  return {
    answerDataset: dataset,
    memorySnippets: [{ file: 'memory.md', key: 'email', value: 'john@example.com' }],
    retrievedChunks: [],
  };
}

describe('AnswerOrchestrator non-ai mode', () => {
  it('answers from dataset and memory and yields manual placeholders for unresolved questions', async () => {
    const orchestrator = new AnswerOrchestrator(sessionConfig());
    const progress: Array<string> = [];
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext(), (q, answer) => {
      progress.push(`${q.id}:${answer === null ? 'null' : String(answer.value)}`);
    });

    expect(answers).toHaveLength(3);
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'answer_key', optionIds: ['opt-blue'], confidence: 1 });
    expect(byId.get('q2')).toMatchObject({ source: 'memory', value: 'john@example.com', needsReview: true });
    expect(byId.get('q3')).toMatchObject({
      value: null,
      source: 'manual',
      confidence: 0,
      error: 'no answer found',
      needsReview: true,
    });
    expect(progress).toEqual(['q1:Blue', 'q2:john@example.com', 'q3:null']);
  });

  it('excludes disabled sources from the context', async () => {
    const config = sessionConfig({
      sources: { answerKey: true, memory: false, vectorStore: true, attachments: true, generalKnowledge: true },
    });
    const orchestrator = new AnswerOrchestrator(config);
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext());
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q2')).toMatchObject({ value: null, source: 'manual' });
  });
});

describe('AnswerOrchestrator ai mode', () => {
  it('fails every question with a clear error when no provider is configured', async () => {
    const orchestrator = new AnswerOrchestrator(sessionConfig({ executionMode: 'ai' }));
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext());
    expect(answers).toHaveLength(3);
    for (const answer of answers) {
      expect(answer.value).toBeNull();
      expect(answer.error).toContain('provider');
      expect(answer.needsReview).toBe(true);
    }
  });

  it('answers from the provider response', async () => {
    const provider = new FakeProvider(
      JSON.stringify({
        answers: [
          { questionId: 'q1', value: 'Blue', optionLabels: ['Blue'], confidence: 0.9, explanation: '', source: 'ai_knowledge' },
          { questionId: 'q2', value: 'john@example.com', confidence: 0.95, explanation: '', source: 'memory' },
          { questionId: 'q3', value: 'Pizza', confidence: 0.87, explanation: '', source: 'ai_knowledge' },
        ],
      }),
    );
    const orchestrator = new AnswerOrchestrator(sessionConfig({ executionMode: 'ai' }), provider);
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext());

    expect(provider.calls).toHaveLength(1);
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'ai_knowledge', optionIds: ['opt-blue'], value: 'Blue', confidence: 0.9 });
    expect(byId.get('q2')?.needsReview).toBeFalsy();
    expect(byId.get('q3')?.needsReview).toBeFalsy();
  });
});

describe('AnswerOrchestrator hybrid mode', () => {
  it('uses the AI only for unresolved questions', async () => {
    const provider = new FakeProvider(
      JSON.stringify({
        answers: [
          { questionId: 'q3', value: 'Pizza', confidence: 0.9, explanation: '', source: 'ai_knowledge' },
        ],
      }),
    );
    const orchestrator = new AnswerOrchestrator(
      sessionConfig({ executionMode: 'hybrid', prompt: { fallbackBehavior: 'ai' } }),
      provider,
    );
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext());

    expect(provider.calls).toHaveLength(1);
    const userMessage = provider.calls[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMessage).toContain('"q3"');
    expect(userMessage).not.toContain('"q1"');

    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'answer_key', confidence: 1 });
    expect(byId.get('q3')).toMatchObject({ source: 'ai_knowledge', value: 'Pizza' });
  });

  it('degrades to the deterministic path when no provider is configured', async () => {
    const orchestrator = new AnswerOrchestrator(sessionConfig({ executionMode: 'hybrid' }));
    const answers = await orchestrator.answerQuestions(makeQuestions(), makeContext());
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'answer_key' });
    expect(byId.get('q3')).toMatchObject({ source: 'manual', value: null });
  });

  it('drops confidence when the final value violates constraints', async () => {
    const questions = makeQuestions().map((q) =>
      q.id === 'q1' ? { ...q, constraints: { pattern: '^[0-9]+$' } } : q,
    );
    const orchestrator = new AnswerOrchestrator(sessionConfig());
    const answers = await orchestrator.answerQuestions(questions, makeContext());
    const answer = answers.find((a) => a.questionId === 'q1');
    expect(answer?.confidence).toBe(0.75);
    expect(answer?.needsReview).toBe(true);
  });
});
