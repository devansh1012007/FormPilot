/**
 * Section I - One question review card: question text, type badge, options,
 * proposed and selected answer, source badge, confidence, explanation,
 * status, manual correction input and re-answer controls.
 */
import { useState } from 'react';
import type { QuestionUpdateEntry } from '../state/SessionContext';
import {
  confidencePercent,
  formatAnswerValue,
  sourceLabel,
  typeLabel,
} from '../lib/display';
import { hasPendingManualValue } from '../lib/dirty-state';

const MAX_VISIBLE_OPTIONS = 6;

interface QuestionReviewCardProps {
  entry: QuestionUpdateEntry;
  onReanswer: (questionId: string, manualValue?: string) => Promise<boolean>;
}

/** Single question card of the review list. */
export function QuestionReviewCard({ entry, onReanswer }: QuestionReviewCardProps) {
  const { question, answer, status } = entry;
  const [manualValue, setManualValue] = useState('');
  const [lastAppliedValue, setLastAppliedValue] = useState<string | null>(null);
  const [applying, setApplying] = useState(false);
  const [applyError, setApplyError] = useState<string | null>(null);

  const options = question.options ?? [];
  const visibleOptions = options.slice(0, MAX_VISIBLE_OPTIONS);
  const hiddenCount = options.length - visibleOptions.length;

  const selectedLabels =
    answer?.optionIds
      ?.map((optionId) => options.find((option) => option.id === optionId)?.label ?? optionId)
      .join(', ') ?? null;
  const selected = selectedLabels ?? formatAnswerValue(answer);
  const confidence = answer ? confidencePercent(answer.confidence) : 0;
  const canApply = hasPendingManualValue(manualValue, lastAppliedValue);

  const applyManual = async () => {
    const value = manualValue.trim();
    if (!hasPendingManualValue(value, lastAppliedValue) || applying) return;

    setApplying(true);
    setApplyError(null);
    try {
      const applied = await onReanswer(question.id, value);
      if (applied) {
        setLastAppliedValue(value);
      } else {
        setApplyError('Could not apply this answer. Check the session state and try again.');
      }
    } catch (error) {
      setApplyError(error instanceof Error ? error.message : String(error));
    } finally {
      setApplying(false);
    }
  };

  return (
    <article className="question-card">
      <div className="q-meta-row">
        <h3 className="q-title">
          {question.title}
          {question.required && <span className="q-required"> *</span>}
        </h3>
        <span className={'status-chip status-chip-' + status}>{status}</span>
      </div>
      <div className="q-meta-row">
        <span className="badge badge-type">{typeLabel(question.type)}</span>
        <span className="badge badge-source">{sourceLabel(answer?.source)}</span>
      </div>

      {options.length > 0 && (
        <div className="q-options">
          {visibleOptions.map((option) => (
            <span key={option.id} className="q-option">{option.label}</span>
          ))}
          {hiddenCount > 0 && <span className="q-more">+{hiddenCount} more</span>}
        </div>
      )}

      <div>
        <span className="q-label">Proposed</span>
        <p className="q-value">{formatAnswerValue(answer)}</p>
      </div>
      <div>
        <span className="q-label">Selected</span>
        <p className="q-value">{selected}</p>
      </div>

      <div className="confidence">
        <span className="q-label">Confidence</span>
        <span className="confidence-track">
          <span className="confidence-fill" style={{ width: confidence + '%' }} />
        </span>
        <span className="confidence-value">{answer ? confidence + '%' : '—'}</span>
      </div>

      {answer?.explanation && <p className="q-explanation">{answer.explanation}</p>}

      <div className="q-correction">
        <input
          type="text"
          placeholder="Manual correction"
          value={manualValue}
          onChange={(event) => setManualValue(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void applyManual();
            }
          }}
        />
        <button
          type="button"
          className={'btn btn-small' + (canApply ? ' btn-primary' : '')}
          disabled={!canApply || applying}
          onClick={() => void applyManual()}
        >
          {applying ? 'Applying...' : lastAppliedValue !== null && !canApply ? 'Applied' : 'Apply'}
        </button>
        <button type="button" className="btn btn-small" onClick={() => void onReanswer(question.id)}>
          Re-answer
        </button>
      </div>
      {applyError && <p className="banner banner-error">{applyError}</p>}
    </article>
  );
}
