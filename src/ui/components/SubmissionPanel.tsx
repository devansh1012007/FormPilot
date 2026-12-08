/**
 * Section G - Submission: manual/automatic mode, review-before-submit and
 * require-all-answered, with an explicit note that submission defaults to
 * manual for safety.
 */
import { usePanel } from '../state/SessionContext';
import type { SubmissionConfig } from '../../shared/messaging';

/** Submission policy card. */
export function SubmissionPanel() {
  const { state, patchSettings } = usePanel();
  const submission = state.settings.submission;

  const update = (patch: Partial<SubmissionConfig>) => {
    patchSettings({ submission: { ...submission, ...patch } });
  };

  return (
    <section className="card">
      <h2 className="card-title">Submission</h2>
      <div className="radio-group inline">
        <label>
          <input
            type="radio"
            name="submission-mode"
            value="manual"
            checked={submission.mode === 'manual'}
            onChange={() => update({ mode: 'manual' })}
          />
          Manual
        </label>
        <label>
          <input
            type="radio"
            name="submission-mode"
            value="automatic"
            checked={submission.mode === 'automatic'}
            onChange={() => update({ mode: 'automatic' })}
          />
          Automatic
        </label>
      </div>
      <div className="card-section check-group">
        <label>
          <input
            type="checkbox"
            checked={submission.reviewBeforeSubmit}
            onChange={() => update({ reviewBeforeSubmit: !submission.reviewBeforeSubmit })}
          />
          Review answers before submitting
        </label>
        <label>
          <input
            type="checkbox"
            checked={submission.requireAllAnswered}
            onChange={() => update({ requireAllAnswered: !submission.requireAllAnswered })}
          />
          Require all questions answered
        </label>
      </div>
      <p className="hint">Submission defaults to manual for safety. Enable automatic only for trusted flows.</p>
    </section>
  );
}
