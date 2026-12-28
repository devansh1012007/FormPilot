/**
 * The session answer orchestrator.
 *
 * Dispatches a batch of questions to the engine matching the session's
 * execution mode (non-ai / ai / hybrid), applies the configured source
 * toggles by reducing the context before it reaches an engine, validates
 * final answers against question constraints, guarantees one
 * NormalizedAnswer per question (unresolved questions get the manual
 * placeholder) and reports progress through the optional callback.
 */
import type { AnswerContext, LLMProvider, NormalizedAnswer, NormalizedQuestion } from '../shared/types';
import type { AnswerSourcesConfig, PromptConfig, SessionConfig } from '../shared/messaging';
import { AIAnswerEngine } from './ai-engine';
import { checkConstraints, classify, CONSTRAINT_VIOLATION_NOTE } from './confidence-engine';
import { HybridEngine, type AnswerProgressCallback } from './hybrid-engine';
import { makeUnresolvedAnswer, NonAIAnswerEngine } from './non-ai-engine';

/** File-name pattern used to attribute retrieved chunks to attachments. */
const ATTACHMENT_SOURCE_PATTERN = /\.(pdf|docx?|xlsx?|pptx?|csv|txt|md|json|ya?ml)\b/i;

const DEFAULT_SOURCES: AnswerSourcesConfig = {
  answerKey: true,
  memory: true,
  vectorStore: true,
  attachments: true,
  generalKnowledge: true,
};

/** Orchestrates answering for one form session. */
export class AnswerOrchestrator {
  constructor(
    private readonly config: SessionConfig,
    private readonly provider?: LLMProvider,
  ) {}

  /**
   * Answer all questions according to the configured execution mode.
   * Returns exactly one NormalizedAnswer per question, in order.
   */
  async answerQuestions(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    onAnswer?: AnswerProgressCallback,
  ): Promise<NormalizedAnswer[]> {
    const reduced = this.reduceContext(context);
    switch (this.config.executionMode) {
      case 'non-ai':
        return this.runNonAi(questions, reduced, onAnswer);
      case 'ai':
        return this.runAi(questions, reduced, onAnswer);
      case 'hybrid':
        return this.runHybrid(questions, reduced, onAnswer);
      default: {
        const exhaustive: never = this.config.executionMode;
        throw new Error(`Unknown execution mode: ${String(exhaustive)}`);
      }
    }
  }

  /** Deterministic mode: answer key, memory and explicitly mapped chunks. */
  private async runNonAi(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    onAnswer?: AnswerProgressCallback,
  ): Promise<NormalizedAnswer[]> {
    const engine = new NonAIAnswerEngine(
      context.answerDataset,
      context.memorySnippets,
      context.retrievedChunks,
      this.config.confidenceThreshold,
    );
    const results: NormalizedAnswer[] = [];
    for (const question of questions) {
      const answer = engine.answer(question);
      onAnswer?.(question, answer);
      results.push(this.finalize(question, answer));
    }
    return results;
  }

  /** AI mode: one batched provider call; failures become failed answers. */
  private async runAi(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    onAnswer?: AnswerProgressCallback,
  ): Promise<NormalizedAnswer[]> {
    if (!this.provider) {
      const message = 'AI mode requires a configured LLM provider (none available)';
      return questions.map((question) => {
        const answer = makeUnresolvedAnswer(question, message);
        onAnswer?.(question, null);
        return answer;
      });
    }
    const engine = new AIAnswerEngine(this.provider, this.aiPromptConfig());
    const answers = await engine.answerQuestions(questions, context);
    const byId = new Map(answers.map((answer) => [answer.questionId, answer] as const));
    return questions.map((question) => {
      const answer = byId.get(question.id) ?? null;
      onAnswer?.(question, answer);
      return this.finalize(question, answer);
    });
  }

  /** Hybrid mode: non-AI first, AI only for unresolved/low-confidence answers. */
  private async runHybrid(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    onAnswer?: AnswerProgressCallback,
  ): Promise<NormalizedAnswer[]> {
    const nonAi = new NonAIAnswerEngine(
      context.answerDataset,
      context.memorySnippets,
      context.retrievedChunks,
      this.config.confidenceThreshold,
    );
    if (!this.provider) {
      // No provider configured: degrade gracefully to the deterministic path.
      return this.runNonAi(questions, context, onAnswer);
    }
    const ai = new AIAnswerEngine(this.provider, this.aiPromptConfig());
    const fallback = this.config.prompt.fallbackBehavior;
    const hybrid = new HybridEngine(nonAi, ai, {
      nonAiThreshold: this.config.confidenceThreshold,
      useAiForUnresolved: fallback === 'ai',
      useAiForLowConfidence: fallback === 'ai',
    });
    const answers = await hybrid.answerQuestions(questions, context, onAnswer);
    return questions.map((question, index) => this.finalize(question, answers[index] ?? makeUnresolvedAnswer(question)));
  }

  /**
   * Remove disabled sources from the context before it reaches an engine:
   * answer key, memory and vector store toggles drop the matching fields,
   * the attachments toggle drops chunks that look like attachment files and
   * the general-knowledge toggle restricts the AI prompt to provided context.
   */
  private reduceContext(context: AnswerContext): AnswerContext {
    const sources = this.config.sources ?? DEFAULT_SOURCES;
    const resumeChunks = context.retrievedChunks.filter((chunk) => chunk.source.startsWith('resume:'));
    const otherChunks = context.retrievedChunks.filter((chunk) => !chunk.source.startsWith('resume:'));
    const retrievedChunks = sources.vectorStore
      ? sources.attachments
        ? otherChunks
        : otherChunks.filter((chunk) => !ATTACHMENT_SOURCE_PATTERN.test(chunk.source))
      : sources.attachments
        ? otherChunks.filter((chunk) => ATTACHMENT_SOURCE_PATTERN.test(chunk.source))
        : [];
    return {
      memorySnippets: sources.memory ? context.memorySnippets : [],
      retrievedChunks: [...resumeChunks, ...retrievedChunks],
      answerDataset: sources.answerKey ? context.answerDataset : undefined,
    };
  }

  /** Clone the prompt config; restrict to provided context when general knowledge is off. */
  private aiPromptConfig(): PromptConfig {
    const prompt: PromptConfig = { ...this.config.prompt };
    const sources = this.config.sources ?? DEFAULT_SOURCES;
    if (!sources.generalKnowledge) {
      const restriction =
        'Use only the provided context (memory, answer key candidates, sources). If the context does not contain the answer, set "value" to null.';
      prompt.formatting = prompt.formatting ? `${prompt.formatting} ${restriction}` : restriction;
    }
    return prompt;
  }

  /**
   * Finalize one answer: null answers become the manual placeholder, values
   * violating question constraints lose 0.25 confidence exactly once, and
   * everything below the auto-accept bar is flagged for review.
   */
  private finalize(question: NormalizedQuestion, answer: NormalizedAnswer | null): NormalizedAnswer {
    let final = answer;
    if (!final) {
      final = makeUnresolvedAnswer(question);
    } else if (final.value === null && !final.error) {
      final = makeUnresolvedAnswer(question, final.explanation ? `no answer found: ${final.explanation}` : 'no answer found');
    }
    final = applyConstraintPenalty(question, final);
    if (classify(final.confidence, this.config.confidenceThreshold) !== 'auto' && !final.needsReview) {
      final = { ...final, needsReview: true };
    }
    return final;
  }
}

/** Apply the constraint penalty once (idempotent via the explanation marker). */
function applyConstraintPenalty(question: NormalizedQuestion, answer: NormalizedAnswer): NormalizedAnswer {
  if (answer.value === null || !question.constraints) return answer;
  if (checkConstraints(answer.value, question.constraints)) return answer;
  if (answer.explanation?.includes(CONSTRAINT_VIOLATION_NOTE)) return answer;
  return {
    ...answer,
    confidence: Math.round(Math.max(0, answer.confidence - 0.25) * 1e6) / 1e6,
    needsReview: true,
    explanation: `${answer.explanation ?? ''} ${CONSTRAINT_VIOLATION_NOTE}`.trim(),
  };
}
