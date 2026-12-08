/**
 * The hybrid answering engine: deterministic answers first, AI only where it
 * is actually needed.
 *
 * Questions answered by the non-AI engine with sufficient confidence are
 * never sent to the provider. Unresolved questions and below-threshold
 * answers (per configuration) are collected into a single AI batch; AI
 * results replace the weak deterministic answers whenever the AI produced a
 * usable value. Anything between the threshold and 0.85 is marked for review.
 */
import type { AnswerContext, NormalizedAnswer, NormalizedQuestion } from '../shared/types';
import type { AIAnswerEngine } from './ai-engine';
import { classify } from './confidence-engine';
import { makeUnresolvedAnswer, NonAIAnswerEngine } from './non-ai-engine';

/** Progress callback invoked once per question with its final (or missing) answer. */
export type AnswerProgressCallback = (question: NormalizedQuestion, answer: NormalizedAnswer | null) => void;

/** Hybrid engine configuration. */
export interface HybridEngineConfig {
  /** Minimum non-AI confidence; answers below it are AI candidates. */
  nonAiThreshold: number;
  /** Send questions the non-AI engine could not answer at all. */
  useAiForUnresolved: boolean;
  /** Send questions the non-AI engine answered below the threshold. */
  useAiForLowConfidence: boolean;
}

/** Hybrid non-AI + AI answering engine. */
export class HybridEngine {
  constructor(
    private readonly nonAi: NonAIAnswerEngine,
    private readonly ai: AIAnswerEngine,
    private readonly config: HybridEngineConfig,
  ) {}

  /**
   * Answer all questions. Deterministic answers at or above the threshold
   * are returned directly; the rest are (optionally) answered by the AI in
   * one batch and merged back. Every unresolved question yields the manual
   * placeholder answer.
   */
  async answerQuestions(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    onAnswer?: AnswerProgressCallback,
  ): Promise<NormalizedAnswer[]> {
    const byId = new Map<string, NormalizedAnswer | null>();
    const aiBatch: NormalizedQuestion[] = [];

    for (const question of questions) {
      const answer = this.nonAi.answer(question);
      byId.set(question.id, answer);
      const sendToAi =
        answer === null
          ? this.config.useAiForUnresolved
          : this.config.useAiForLowConfidence && answer.confidence < this.config.nonAiThreshold;
      if (sendToAi) aiBatch.push(question);
      else onAnswer?.(question, answer);
    }

    if (aiBatch.length > 0) {
      let aiAnswers: NormalizedAnswer[] = [];
      try {
        aiAnswers = await this.ai.answerQuestions(aiBatch, context);
      } catch (error) {
        const message = `AI answering failed: ${error instanceof Error ? error.message : String(error)}`;
        aiAnswers = aiBatch.map((question) => makeUnresolvedAnswer(question, message));
      }
      const aiById = new Map(aiAnswers.map((answer) => [answer.questionId, answer] as const));
      for (const question of aiBatch) {
        const aiAnswer = aiById.get(question.id) ?? makeUnresolvedAnswer(question, 'AI returned no answer');
        const previous = byId.get(question.id) ?? null;
        // Keep the weak deterministic answer when the AI failed outright.
        const merged = previous !== null && aiAnswer.value === null ? previous : aiAnswer;
        byId.set(question.id, merged);
        onAnswer?.(question, merged);
      }
    }

    return questions.map((question) => {
      const answer = byId.get(question.id);
      const finalAnswer = answer ?? makeUnresolvedAnswer(question);
      return markForReview(finalAnswer, this.config.nonAiThreshold);
    });
  }
}

/** Flag answers that are not auto-acceptable for review. */
function markForReview(answer: NormalizedAnswer, threshold: number): NormalizedAnswer {
  if (classify(answer.confidence, threshold) === 'auto') return answer;
  return answer.needsReview ? answer : { ...answer, needsReview: true };
}
