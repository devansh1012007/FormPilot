/**
 * Pure display helpers shared by panel components (labels, formatting).
 */
import type {
  AdapterCapabilities,
  AnswerSourceType,
  NormalizedAnswer,
  QuestionType,
} from '../../shared/types';

/** Human labels for answer sources. */
const SOURCE_LABELS: Record<AnswerSourceType, string> = {
  answer_key: 'Answer key',
  memory: 'Memory',
  vector_store: 'Vector DB',
  attachment: 'File',
  ai_knowledge: 'AI knowledge',
  manual: 'Manual',
};

/** Get the display label for an answer source. */
export function sourceLabel(source: AnswerSourceType | undefined): string {
  if (!source) return '—';
  return SOURCE_LABELS[source] ?? source;
}

/** Format an answer value (string, string[] or number) for display. */
export function formatAnswerValue(answer: NormalizedAnswer | undefined): string {
  if (!answer) return '—';
  const { value } = answer;
  if (value === null || value === undefined) return '—';
  if (Array.isArray(value)) return value.length > 0 ? value.join(', ') : '—';
  return String(value);
}

/** Convert a 0..1 confidence into a clamped 0..100 percentage. */
export function confidencePercent(confidence: number | undefined): number {
  if (typeof confidence !== 'number' || Number.isNaN(confidence)) return 0;
  return Math.round(Math.min(Math.max(confidence, 0), 1) * 100);
}

/** Make a question type machine-readable label human-friendly. */
export function typeLabel(type: QuestionType): string {
  return type.replace(/_/g, ' ');
}

/** Capability badges shown in the detection panel. */
export const ADAPTER_CAPABILITY_LABELS: ReadonlyArray<{
  key: keyof AdapterCapabilities;
  label: string;
}> = [
  { key: 'navigation', label: 'Navigation' },
  { key: 'previousNavigation', label: 'Back navigation' },
  { key: 'conditionalQuestions', label: 'Conditional questions' },
  { key: 'fileUpload', label: 'File upload' },
  { key: 'submission', label: 'Submission' },
  { key: 'validation', label: 'Validation' },
  { key: 'imageQuestions', label: 'Image questions' },
  { key: 'dynamicQuestions', label: 'Dynamic questions' },
];
