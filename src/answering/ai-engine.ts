/**
 * The LLM-backed answering engine.
 *
 * Builds a strict prompt from the normalized questions plus the answer
 * context (memory snippets, retrieved sources, answer-key candidates), asks
 * the injected provider for a strict-JSON response and coerces it back into
 * {@link NormalizedAnswer}s. Image questions are routed to a separate
 * vision call when the provider supports it; everything degrades gracefully
 * to text-only answering.
 */
import type { AnswerContext, ChatMessage, LLMProvider, NormalizedAnswer, NormalizedQuestion } from '../shared/types';
import type { PromptConfig } from '../shared/messaging';
import { matchOptionLabels, matchQuestionEntry } from './matching';
import { checkConstraints, CONSTRAINT_VIOLATION_NOTE } from './confidence-engine';
import { isChoiceQuestion, isMultiType } from './non-ai-engine';

/** Output contract appended verbatim to every user prompt. */
export const OUTPUT_CONTRACT =
  'Respond with strict JSON: {"answers":[{"questionId":string,"value":string|string[]|number,"optionLabels":string[],"confidence":0-1,"explanation":string,"source":"memory"|"answer_key"|"ai_knowledge"}]}';

/** A raw answer object as returned by the model. */
interface RawAIAnswer {
  value?: unknown;
  optionLabels?: unknown;
  confidence?: unknown;
  explanation?: unknown;
  source?: unknown;
}

/**
 * The AI answering engine. One provider instance is injected; the engine
 * itself holds no state between calls.
 */
export class AIAnswerEngine {
  constructor(
    private readonly provider: LLMProvider,
    private readonly promptConfig: PromptConfig,
  ) {}

  /**
   * Answer a batch of questions with one text call (plus one extra call per
   * image question). Every question is guaranteed a NormalizedAnswer in the
   * result; failures become error answers rather than exceptions.
   */
  async answerQuestions(
    questions: NormalizedQuestion[],
    context: AnswerContext,
    formTitle?: string,
  ): Promise<NormalizedAnswer[]> {
    if (questions.length === 0) return [];

    const visionCapable = this.provider.capabilities.vision;
    const withImage: NormalizedQuestion[] = [];
    const textBatch: NormalizedQuestion[] = [];
    for (const question of questions) {
      const imageUrl = question.metadata?.['imageUrl'];
      if (visionCapable && typeof imageUrl === 'string' && imageUrl.trim()) withImage.push(question);
      else textBatch.push(question);
    }

    const results = new Map<string, NormalizedAnswer>();
    if (textBatch.length > 0) {
      for (const answer of await this.requestAnswers(textBatch, context, formTitle)) {
        results.set(answer.questionId, answer);
      }
    }
    for (const question of withImage) {
      const dataUrl = await toDataUrl(String(question.metadata?.['imageUrl']));
      // Degrade gracefully: without a usable image the question is answered text-only.
      const answers = await this.requestAnswers([question], context, formTitle, dataUrl ? [dataUrl] : undefined);
      for (const answer of answers) results.set(answer.questionId, answer);
    }

    return questions.map((question) => results.get(question.id) ?? errorAnswer(question, 'no answer returned'));
  }

  /** Run one chat call and coerce the response for a batch of questions. */
  private async requestAnswers(
    batch: NormalizedQuestion[],
    context: AnswerContext,
    formTitle?: string,
    images?: string[],
  ): Promise<NormalizedAnswer[]> {
    const messages: ChatMessage[] = [
      { role: 'system', content: this.buildSystemPrompt() },
      { role: 'user', content: this.buildUserPrompt(batch, context, formTitle, images !== undefined) },
    ];
    if (images && images.length > 0) messages[1].images = images;

    let raw = '';
    try {
      const result = await this.provider.chat({ messages, json: true, temperature: 0.2 });
      raw = result?.text ?? '';
    } catch (error) {
      const message = `AI provider failed: ${error instanceof Error ? error.message : String(error)}`;
      return batch.map((question) => errorAnswer(question, message));
    }

    const parsed = this.parseResponse(raw);
    if (parsed === null) {
      const message = 'AI returned an empty or unparseable response';
      return batch.map((question) => errorAnswer(question, message));
    }
    return batch.map((question) => this.coerceAnswer(question, parsed.get(question.id) ?? null));
  }

  /** Compose the system prompt from the prompt config. */
  private buildSystemPrompt(): string {
    const config = this.promptConfig;
    const parts: string[] = [
      'You are FormPilot, an assistant that fills online forms on behalf of the user. Answer every question accurately.',
    ];
    if (config.global && config.global.trim()) parts.push(config.global.trim());
    parts.push(config.formatting?.trim() || 'Answer with the exact value only. Do not add commentary to values.');
    parts.push(config.language?.trim() ? `Write answers in ${config.language}.` : 'Write answers in the same language as the form.');
    parts.push(config.tone?.trim() ? `Tone: ${config.tone}.` : 'Tone: neutral.');
    parts.push(lengthGuidance(config.answerLength));
    parts.push(fallbackGuidance(config.fallbackBehavior));
    return parts.join('\n\n');
  }

  /** Compose the JSON user payload plus the output contract. */
  private buildUserPrompt(
    batch: NormalizedQuestion[],
    context: AnswerContext,
    formTitle: string | undefined,
    hasImages: boolean,
  ): string {
    const payload = {
      formTitle: formTitle ?? '',
      context: {
        memory: context.memorySnippets.map((snippet) => ({ key: snippet.key, value: snippet.value })),
        sources: context.retrievedChunks.map((chunk) => `[${chunk.source}]\n${chunk.text}`),
        answerKeyCandidates: this.answerKeyCandidates(batch, context),
      },
      questions: batch.map((question) => ({
        id: question.id,
        title: question.title,
        description: question.description ?? '',
        type: question.type,
        required: question.required,
        options: (question.options ?? []).map((option) => option.label),
        constraints: question.constraints ?? {},
      })),
    };
    let prompt = JSON.stringify(payload, null, 2);
    if (hasImages) prompt = 'The attached image belongs to the first question below.\n\n' + prompt;
    return `${prompt}\n\n${OUTPUT_CONTRACT}`;
  }

  /** Collect matching answer-key entries for the batch (context candidates). */
  private answerKeyCandidates(batch: NormalizedQuestion[], context: AnswerContext): Array<{
    questionId: string;
    questionText: string;
    answers: string[];
  }> {
    const dataset = context.answerDataset;
    if (!dataset || dataset.entries.length === 0) return [];
    const candidates: Array<{ questionId: string; questionText: string; answers: string[] }> = [];
    for (const question of batch) {
      const match = matchQuestionEntry(question, dataset);
      if (match.entry) {
        candidates.push({ questionId: question.id, questionText: match.entry.questionText, answers: match.entry.answers });
      }
    }
    return candidates;
  }

  /** Parse the provider response into questionId -> raw answer. */
  private parseResponse(raw: string): Map<string, RawAIAnswer> | null {
    const text = extractJsonText(raw);
    if (!text) return null;
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      return null;
    }
    if (typeof data !== 'object' || data === null) return null;
    const answers = (data as { answers?: unknown }).answers;
    if (!Array.isArray(answers)) return null;
    const map = new Map<string, RawAIAnswer>();
    for (const item of answers) {
      if (typeof item !== 'object' || item === null) continue;
      const questionId = (item as { questionId?: unknown }).questionId;
      if (typeof questionId === 'string' && questionId) map.set(questionId, item as RawAIAnswer);
    }
    return map;
  }

  /** Coerce one raw model answer into a NormalizedAnswer. */
  private coerceAnswer(question: NormalizedQuestion, item: RawAIAnswer | null): NormalizedAnswer {
    if (!item) return errorAnswer(question, 'no answer returned');

    const value = coerceValue(item.value);
    const options = question.options ?? [];
    const labels = Array.isArray(item.optionLabels)
      ? item.optionLabels.filter((label): label is string => typeof label === 'string' && label.trim() !== '')
      : [];

    let candidateTexts: string[] = [];
    if (labels.length > 0) candidateTexts = labels;
    else if (isChoiceQuestion(question.type) && options.length > 0) {
      if (typeof value === 'string') candidateTexts = [value];
      else if (Array.isArray(value)) candidateTexts = value;
    }

    const resolved: Array<{ optionId: string; label: string }> = [];
    let unresolvedLabelCount = 0;
    if (candidateTexts.length > 0 && options.length > 0) {
      for (const text of candidateTexts) {
        const hit = matchOptionLabels(text, options);
        if (hit) resolved.push(hit);
        else unresolvedLabelCount += 1;
      }
    }

    let optionIds: string[] | undefined;
    let finalValue: string | string[] | number | null = value;
    if (resolved.length > 0) {
      optionIds = resolved.map((r) => r.optionId);
      finalValue = aiChoiceValue(question, resolved);
    }

    let confidence =
      typeof item.confidence === 'number' && Number.isFinite(item.confidence) ? item.confidence : 0.5;
    confidence = clamp01(confidence - 0.2 * unresolvedLabelCount);
    const constraintsSatisfied = checkConstraints(finalValue, question.constraints);
    if (!constraintsSatisfied) confidence = clamp01(confidence - 0.25);

    const notes: string[] = [];
    if (unresolvedLabelCount > 0) notes.push(`${unresolvedLabelCount} option label(s) could not be resolved`);
    if (!constraintsSatisfied) notes.push(CONSTRAINT_VIOLATION_NOTE);
    const explanationParts = [typeof item.explanation === 'string' ? item.explanation : '', ...notes].filter(Boolean);

    return {
      questionId: question.id,
      questionTitle: question.title,
      value: finalValue,
      optionIds,
      source: coerceSource(item.source),
      confidence,
      explanation: explanationParts.length > 0 ? explanationParts.join('; ') : undefined,
      needsReview: finalValue === null || undefined,
    };
  }
}

/** Compute the value for a choice answer resolved from model labels. */
function aiChoiceValue(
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

/** Build an error answer for a question the provider could not answer. */
function errorAnswer(question: NormalizedQuestion, message: string): NormalizedAnswer {
  return {
    questionId: question.id,
    questionTitle: question.title,
    value: null,
    source: 'ai_knowledge',
    confidence: 0,
    error: message,
    needsReview: true,
  };
}

/** Coerce a raw model value into string | string[] | number | null. */
function coerceValue(value: unknown): string | string[] | number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) {
    const items = value
      .map((item) => {
        if (typeof item === 'string') return item;
        if (typeof item === 'number' && Number.isFinite(item)) return String(item);
        return null;
      })
      .filter((item): item is string => item !== null && item.trim() !== '');
    return items.length > 0 ? items : null;
  }
  return null;
}

/** Map a model-reported source onto the allowed answer source types. */
function coerceSource(source: unknown): 'memory' | 'answer_key' | 'ai_knowledge' {
  return source === 'memory' || source === 'answer_key' ? source : 'ai_knowledge';
}

/** Clamp a number to 0..1 (rounded to 6 decimals). */
function clamp01(value: number): number {
  return Math.round(Math.min(1, Math.max(0, value)) * 1e6) / 1e6;
}

/** Guidance text for the configured answer length. */
function lengthGuidance(answerLength: PromptConfig['answerLength']): string {
  switch (answerLength) {
    case 'concise':
      return 'Keep answers concise: a few words whenever possible.';
    case 'detailed':
      return 'Answer in two to four sentences when the question allows it.';
    case 'normal':
      return 'Answer in one sentence unless the question requires more detail.';
    default:
      return 'Answer at a length appropriate for the question.';
  }
}

/** Guidance text for the configured fallback behavior. */
function fallbackGuidance(fallback: PromptConfig['fallbackBehavior']): string {
  switch (fallback) {
    case 'ai':
      return 'If you cannot determine an answer, provide your best guess and set "confidence" below 0.5.';
    case 'ask_user':
      return 'If you cannot determine an answer, set "value" to null so the user can fill it in manually.';
    default:
      return 'If you cannot determine an answer, set "value" to null and explain why in "explanation".';
  }
}

/** Strip markdown code fences and extract the outermost JSON object. */
function extractJsonText(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  let text = trimmed;
  const fenced = text.match(/^```[a-zA-Z]*\s*\n([\s\S]*?)\n?\s*```$/);
  if (fenced) text = fenced[1].trim();
  else if (text.startsWith('```')) {
    text = text.replace(/^```[a-zA-Z]*\s*/, '').replace(/```\s*$/, '').trim();
  }
  try {
    JSON.parse(text);
    return text;
  } catch {
    const start = text.indexOf('{');
    const end = text.lastIndexOf('}');
    if (start >= 0 && end > start) {
      const slice = text.slice(start, end + 1);
      try {
        JSON.parse(slice);
        return slice;
      } catch {
        return null;
      }
    }
    return null;
  }
}

/**
 * Convert an image URL into a data URL usable in chat messages. Data URLs
 * pass through unchanged; http(s) URLs are fetched once and converted. Any
 * failure resolves to null so callers can degrade to text-only answering.
 */
async function toDataUrl(url: string): Promise<string | null> {
  if (url.startsWith('data:')) return url;
  if (!/^https?:\/\//i.test(url)) return null;
  try {
    const response = await fetch(url);
    if (!response.ok) return null;
    const blob = await response.blob();
    const bytes = new Uint8Array(await blob.arrayBuffer());
    const chunks: string[] = [];
    for (let i = 0; i < bytes.length; i += 0x8000) {
      chunks.push(String.fromCharCode(...bytes.subarray(i, i + 0x8000)));
    }
    return `data:${blob.type || 'image/png'};base64,${btoa(chunks.join(''))}`;
  } catch {
    return null;
  }
}
