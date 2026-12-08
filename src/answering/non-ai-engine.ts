/**
 * The deterministic (non-AI) answering engine.
 *
 * Resolution order: answer key entries first (with option resolution for
 * choice questions), then memory snippets, then retrieved chunks that the
 * user explicitly mapped to a question. The engine consumes and produces
 * normalized data only; it never touches the DOM or any provider.
 */
import type {
  AnswerDataset,
  AnswerKeyEntry,
  AnswerSourceType,
  FormOption,
  MemorySnippet,
  NormalizedAnswer,
  NormalizedQuestion,
  QuestionType,
  RetrievedChunk,
} from '../shared/types';
import { matchMemorySnippet, matchOptionLabels, matchQuestionEntry } from './matching';
import { checkConstraints, classify, CONSTRAINT_VIOLATION_NOTE, scoreAnswer } from './confidence-engine';

/** Question types whose answer is expressed through options. */
const CHOICE_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>([
  'single_choice',
  'multiple_choice',
  'dropdown',
  'linear_scale',
  'rating',
  'ranking',
  'likert',
  'single_choice_grid',
  'multiple_choice_grid',
]);

/** Question types answered with free text values. */
const TEXT_TYPES: ReadonlySet<QuestionType> = new Set<QuestionType>([
  'short_text',
  'long_text',
  'email',
  'phone',
  'number',
  'date',
  'time',
  'url',
  'address',
  'unknown',
]);

/** True for questions answered by selecting one or more options. */
export function isChoiceQuestion(type: QuestionType): boolean {
  return CHOICE_TYPES.has(type);
}

/** True for questions answered with a free-form value. */
export function isTextQuestion(type: QuestionType): boolean {
  return TEXT_TYPES.has(type);
}

/** True for questions that can hold multiple selected options. */
export function isMultiType(type: QuestionType): boolean {
  return type === 'multiple_choice' || type === 'multiple_choice_grid' || type === 'ranking';
}

/**
 * Build the placeholder answer used for every question the engines could not
 * resolve: value null, source 'manual', confidence 0, flagged for review.
 */
export function makeUnresolvedAnswer(question: NormalizedQuestion, message = 'no answer found'): NormalizedAnswer {
  return {
    questionId: question.id,
    questionTitle: question.title,
    value: null,
    source: 'manual',
    confidence: 0,
    error: message,
    needsReview: true,
  };
}

/**
 * The deterministic answering engine.
 *
 * Choice questions resolve the dataset entry's answers against the question
 * options (multiple_choice / ranking / grid-multi select every matched
 * option). Text questions use the entry's primary answer, else the matching
 * memory snippet value, else a retrieved chunk when the user explicitly
 * mapped it via question metadata. Unmatched questions return null.
 */
export class NonAIAnswerEngine {
  private readonly dataset?: AnswerDataset;
  private readonly memorySnippets: MemorySnippet[];
  private readonly retrievedChunks: RetrievedChunk[];
  private readonly threshold: number;

  /**
   * @param dataset Parsed answer key (optional).
   * @param memorySnippets User memory facts (optional).
   * @param retrievedChunks Retrieved knowledge chunks (optional).
   * @param threshold Session confidence threshold used for needsReview triage.
   */
  constructor(
    dataset?: AnswerDataset,
    memorySnippets: MemorySnippet[] = [],
    retrievedChunks: RetrievedChunk[] = [],
    threshold = 0.7,
  ) {
    this.dataset = dataset;
    this.memorySnippets = memorySnippets ?? [];
    this.retrievedChunks = retrievedChunks ?? [];
    this.threshold = threshold;
  }

  /** Answer a single question; null when no source can answer it. */
  answer(question: NormalizedQuestion): NormalizedAnswer | null {
    let answer: NormalizedAnswer | null = null;

    if (this.dataset && this.dataset.entries.length > 0) {
      const match = matchQuestionEntry(question, this.dataset);
      if (match.entry && match.matchType !== 'none') {
        answer = isChoiceQuestion(question.type)
          ? this.choiceAnswerFromEntry(question, match.entry, match.matchType, match.score)
          : this.textAnswer(question, match.entry.answers[0] ?? '', 'answer_key', match.entry.source, match.matchType, match.score);
      }
    }

    if (answer === null) {
      const snippet = matchMemorySnippet(question, this.memorySnippets);
      if (snippet) {
        if (isChoiceQuestion(question.type)) {
          const resolved = matchOptionLabels(snippet.value, question.options ?? []);
          if (resolved) {
            answer = this.buildChoiceAnswer(question, [resolved], 'memory', 0.75, 'memory', snippet.file, snippet.value);
          }
        } else {
          answer = this.textAnswer(question, snippet.value, 'memory', snippet.file, 'memory', 0.75);
        }
      }
    }

    if (answer === null && isTextQuestion(question.type)) {
      const chunk = findMappedChunk(question, this.retrievedChunks);
      if (chunk) {
        answer = this.textAnswer(question, chunk.text, 'vector_store', chunk.source, 'semantic', 0.8);
      }
    }
    return answer;
  }

  /** Resolve a dataset entry against the question options. */
  private choiceAnswerFromEntry(
    question: NormalizedQuestion,
    entry: AnswerKeyEntry,
    matchType: 'exact' | 'normalized' | 'fuzzy',
    matchScore: number,
  ): NormalizedAnswer {
    const options: FormOption[] = question.options ?? [];
    const resolved: Array<{ optionId: string; label: string }> = [];
    if (isMultiType(question.type)) {
      for (const variant of entry.answers) {
        const hit = matchOptionLabels(variant, options);
        if (hit && !resolved.some((r) => r.optionId === hit.optionId)) resolved.push(hit);
      }
    } else {
      for (const variant of entry.answers) {
        const hit = matchOptionLabels(variant, options);
        if (hit) {
          resolved.push(hit);
          break;
        }
      }
    }
    return this.buildChoiceAnswer(question, resolved, matchType, matchScore, 'answer_key', entry.source, entry.answers[0] ?? '');
  }

  /** Assemble a choice answer (shared by answer-key and memory paths). */
  private buildChoiceAnswer(
    question: NormalizedQuestion,
    resolved: Array<{ optionId: string; label: string }>,
    matchType: 'exact' | 'normalized' | 'fuzzy' | 'memory',
    matchScore: number,
    source: AnswerSourceType,
    sourceRef: string,
    fallbackValue: string,
  ): NormalizedAnswer {
    const optionResolved = resolved.length > 0;
    const value = optionResolved ? choiceValue(question, resolved) : fallbackValue;
    const constraintsSatisfied = checkConstraints(value, question.constraints);
    const confidence = scoreAnswer({
      matchType,
      matchScore,
      optionResolved,
      required: question.required,
      constraintsSatisfied,
    });

    const notes: string[] = [];
    if (!optionResolved) notes.push('answer did not resolve to any option');
    if (!constraintsSatisfied) notes.push(CONSTRAINT_VIOLATION_NOTE);
    const sourceLabel = source === 'answer_key' ? 'answer key' : 'memory';
    const explanation = `Answer from ${sourceLabel} (${matchType} match, score ${matchScore.toFixed(2)})${notes.length ? `; ${notes.join('; ')}` : ''}`;

    return {
      questionId: question.id,
      questionTitle: question.title,
      value,
      optionIds: optionResolved ? resolved.map((r) => r.optionId) : undefined,
      source,
      sourceRef,
      confidence,
      explanation,
      needsReview: classify(confidence, this.threshold) !== 'auto' || undefined,
    };
  }

  /** Assemble a free-text answer from an entry, memory snippet or chunk. */
  private textAnswer(
    question: NormalizedQuestion,
    rawValue: string,
    source: AnswerSourceType,
    sourceRef: string,
    matchType: 'exact' | 'normalized' | 'fuzzy' | 'memory' | 'semantic',
    matchScore: number,
  ): NormalizedAnswer {
    let value: string | number = rawValue.trim();
    if (question.type === 'number' && value !== '') {
      const numeric = Number(value);
      if (Number.isFinite(numeric)) value = numeric;
    }
    const constraintsSatisfied = checkConstraints(value, question.constraints);
    const confidence = scoreAnswer({
      matchType,
      matchScore,
      optionResolved: true,
      required: question.required,
      constraintsSatisfied,
    });
    const sourceLabel =
      source === 'memory' ? 'memory' : source === 'vector_store' ? 'retrieved knowledge' : 'answer key';
    const explanation = `Answer from ${sourceLabel} (${matchType} match${source === 'answer_key' ? `, score ${matchScore.toFixed(2)}` : ''})${constraintsSatisfied ? '' : `; ${CONSTRAINT_VIOLATION_NOTE}`}`;

    return {
      questionId: question.id,
      questionTitle: question.title,
      value,
      source,
      sourceRef,
      confidence,
      explanation,
      needsReview: classify(confidence, this.threshold) !== 'auto' || undefined,
    };
  }
}

/** Compute the value for a resolved choice selection. */
function choiceValue(
  question: NormalizedQuestion,
  resolved: Array<{ optionId: string; label: string }>,
): string | string[] | number {
  const options = question.options ?? [];
  const resolve = (hit: { optionId: string; label: string }): string => {
    const option = options.find((o) => o.id === hit.optionId);
    return option?.value ?? option?.label ?? hit.label;
  };
  if (isMultiType(question.type)) return resolved.map(resolve);
  const single = resolve(resolved[0] ?? { optionId: '', label: '' });
  if ((question.type === 'linear_scale' || question.type === 'rating') && single !== '') {
    const numeric = Number(single);
    if (Number.isFinite(numeric)) return numeric;
  }
  return single;
}

/**
 * Find the retrieved chunk a user explicitly mapped to a question via
 * metadata: retrievedChunkIndex / chunkIndex (number) or sourceChunk /
 * retrievedChunk / chunkSource (source name or text prefix).
 */
export function findMappedChunk(question: NormalizedQuestion, chunks: RetrievedChunk[]): RetrievedChunk | null {
  if (chunks.length === 0 || !question.metadata) return null;
  const meta = question.metadata;
  const index = meta['retrievedChunkIndex'] !== undefined ? meta['retrievedChunkIndex'] : meta['chunkIndex'];
  if (typeof index === 'number' && Number.isInteger(index)) {
    const chunk = chunks[index];
    if (chunk) return chunk;
    return null;
  }
  const reference =
    meta['sourceChunk'] !== undefined ? meta['sourceChunk'] : meta['retrievedChunk'] !== undefined ? meta['retrievedChunk'] : meta['chunkSource'];
  if (typeof reference === 'string' && reference.trim()) {
    return chunks.find((c) => c.source === reference) ?? chunks.find((c) => c.text.startsWith(reference)) ?? null;
  }
  return null;
}
