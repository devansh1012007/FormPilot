import { describe, expect, it } from 'vitest';
import { AIAnswerEngine, HybridEngine, NonAIAnswerEngine } from '../../src/answering';
import type {
  AnswerContext,
  AnswerDataset,
  AnswerKeyEntry,
  ChatRequest,
  ChatResult,
  LLMProvider,
  NormalizedQuestion,
} from '../../src/shared/types';
import { normalizeText } from '../../src/shared/utils';

/** In-memory LLMProvider stub that records every chat call. */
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

function entry(questionText: string, answers: string[]): AnswerKeyEntry {
  return { questionText, normalizedQuestionText: normalizeText(questionText), answers, source: 'key.json' };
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
      title: 'What is your dream job?',
      type: 'short_text',
      required: false,
      locator: { strategy: 'css', selector: '#q2' },
    },
    {
      id: 'q3',
      title: 'What is your email address?',
      type: 'email',
      required: false,
      locator: { strategy: 'css', selector: '#q3' },
    },
    {
      id: 'q4',
      title: 'What is your lucky number?',
      type: 'short_text',
      required: false,
      locator: { strategy: 'css', selector: '#q4' },
    },
  ];
}

function makeContext(): AnswerContext {
  const dataset: AnswerDataset = {
    entries: [
      entry('What is your favorite color?', ['Blue']),
      entry('lucky number', ['42']),
    ],
    source: 'key.json',
    format: 'json',
  };
  return {
    answerDataset: dataset,
    memorySnippets: [{ file: 'memory.md', key: 'email', value: 'john@example.com' }],
    retrievedChunks: [],
  };
}

function buildHybrid(
  provider: FakeProvider,
  config: { nonAiThreshold: number; useAiForUnresolved: boolean; useAiForLowConfidence: boolean },
): HybridEngine {
  const context = makeContext();
  const nonAi = new NonAIAnswerEngine(context.answerDataset, context.memorySnippets, context.retrievedChunks, config.nonAiThreshold);
  const ai = new AIAnswerEngine(provider, {});
  return new HybridEngine(nonAi, ai, config);
}

describe('HybridEngine', () => {
  it('sends only unresolved and low-confidence questions to the AI in one batch', async () => {
    const provider = new FakeProvider(
      JSON.stringify({
        answers: [
          { questionId: 'q2', value: 'Pizza', optionLabels: [], confidence: 0.9, explanation: 'popular choice', source: 'ai_knowledge' },
          { questionId: 'q4', value: '7', optionLabels: [], confidence: 0.88, explanation: 'lucky number', source: 'ai_knowledge' },
        ],
      }),
    );
    const engine = buildHybrid(provider, { nonAiThreshold: 0.75, useAiForUnresolved: true, useAiForLowConfidence: true });
    const questions = makeQuestions();
    const progress: Array<string> = [];

    const answers = await engine.answerQuestions(questions, makeContext(), (q, answer) => {
      progress.push(`${q.id}:${answer === null ? 'null' : answer.value}`);
    });

    // One batched call; the exact-match (q1) and memory (q3, 0.75 >= 0.75) answers never reach the provider.
    expect(provider.calls).toHaveLength(1);
    const userMessage = provider.calls[0]?.messages.find((m) => m.role === 'user')?.content ?? '';
    expect(userMessage).toContain('"q2"');
    expect(userMessage).toContain('"q4"');
    expect(userMessage).not.toContain('"q1"');
    expect(userMessage).not.toContain('"q3"');

    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'answer_key', optionIds: ['opt-blue'], confidence: 1 });
    expect(byId.get('q2')).toMatchObject({ source: 'ai_knowledge', value: 'Pizza', confidence: 0.9 });
    expect(byId.get('q3')).toMatchObject({ source: 'memory', value: 'john@example.com', confidence: 0.75 });
    expect(byId.get('q4')).toMatchObject({ source: 'ai_knowledge', value: '7', confidence: 0.88 });

    // Needs review is set for anything between the threshold and 0.85.
    expect(byId.get('q3')?.needsReview).toBe(true);
    expect(byId.get('q4')?.needsReview).toBeFalsy();

    // Progress is reported exactly once per question.
    expect(progress).toHaveLength(4);
    expect(progress).toContain('q1:Blue');
    expect(progress).toContain('q2:Pizza');
  });

  it('keeps deterministic answers when AI usage is disabled', async () => {
    const provider = new FakeProvider('{}');
    const engine = buildHybrid(provider, { nonAiThreshold: 0.75, useAiForUnresolved: false, useAiForLowConfidence: false });
    const answers = await engine.answerQuestions(makeQuestions(), makeContext());

    expect(provider.calls).toHaveLength(0);
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q1')).toMatchObject({ source: 'answer_key', confidence: 1 });
    expect(byId.get('q2')).toMatchObject({ value: null, source: 'manual', confidence: 0, needsReview: true });
    expect(byId.get('q2')?.error).toBe('no answer found');
    expect(byId.get('q4')).toMatchObject({ source: 'answer_key', value: '42', confidence: 0.7, needsReview: true });
  });

  it('keeps the deterministic answer when the AI response is unparseable', async () => {
    const provider = new FakeProvider('Sorry, I cannot answer that in JSON.');
    const engine = buildHybrid(provider, { nonAiThreshold: 0.75, useAiForUnresolved: true, useAiForLowConfidence: true });
    const answers = await engine.answerQuestions(makeQuestions(), makeContext());

    expect(provider.calls).toHaveLength(1);
    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    const q2 = byId.get('q2');
    expect(q2?.value).toBeNull();
    expect(q2?.error).toContain('unparseable');
    expect(q2?.needsReview).toBe(true);
    // The low-confidence deterministic answer survives the failed AI call.
    expect(byId.get('q4')).toMatchObject({ source: 'answer_key', value: '42', confidence: 0.7 });
  });

  it('replaces low-confidence deterministic answers with usable AI answers', async () => {
    const provider = new FakeProvider(
      JSON.stringify({
        answers: [{ questionId: 'q4', value: '7', optionLabels: [], confidence: 0.88, explanation: 'guessed', source: 'ai_knowledge' }],
      }),
    );
    const engine = buildHybrid(provider, { nonAiThreshold: 0.75, useAiForUnresolved: false, useAiForLowConfidence: true });
    const answers = await engine.answerQuestions(makeQuestions(), makeContext());

    const byId = new Map(answers.map((a) => [a.questionId, a] as const));
    expect(byId.get('q4')).toMatchObject({ source: 'ai_knowledge', value: '7', confidence: 0.88 });
    expect(byId.get('q2')?.value).toBeNull();
  });
});
