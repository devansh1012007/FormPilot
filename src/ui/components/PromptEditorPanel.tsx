/**
 * Section E - Prompt editor: global prompt, per-form prompt, formatting
 * instructions, language, tone and answer length.
 */
import { usePanel } from '../state/SessionContext';
import type { PromptConfig } from '../../shared/messaging';

/** Prompt editor card. */
export function PromptEditorPanel() {
  const { state, patchSettings } = usePanel();
  const prompt = state.settings.prompt;

  const update = (patch: Partial<PromptConfig>) => {
    patchSettings({ prompt: { ...prompt, ...patch } });
  };

  return (
    <section className="card">
      <h2 className="card-title">Prompt</h2>
      <div className="stack">
        <label className="field-row grow">
          <span className="q-label">Global prompt</span>
          <textarea
            rows={3}
            value={prompt.global ?? ''}
            placeholder="Instructions applied to every form."
            onChange={(event) => update({ global: event.target.value })}
          />
        </label>
        <label className="field-row grow">
          <span className="q-label">Per-form prompt</span>
          <textarea
            rows={3}
            value={prompt.perForm ?? ''}
            placeholder="Instructions for this specific form."
            onChange={(event) => update({ perForm: event.target.value })}
          />
        </label>
        <label className="field-row grow">
          <span className="q-label">Formatting instructions</span>
          <textarea
            rows={2}
            value={prompt.formatting ?? ''}
            placeholder="e.g. Always answer with full sentences."
            onChange={(event) => update({ formatting: event.target.value })}
          />
        </label>
        <div className="field-row">
          <label className="field-row grow">
            <span className="q-label">Language</span>
            <input
              type="text"
              value={prompt.language ?? ''}
              placeholder="e.g. English"
              onChange={(event) => update({ language: event.target.value })}
            />
          </label>
          <label className="field-row grow">
            <span className="q-label">Tone</span>
            <input
              type="text"
              value={prompt.tone ?? ''}
              placeholder="e.g. professional"
              onChange={(event) => update({ tone: event.target.value })}
            />
          </label>
        </div>
        <label className="field-row grow">
          <span className="q-label">Answer length</span>
          <select
            value={prompt.answerLength ?? 'normal'}
            onChange={(event) =>
              update({ answerLength: event.target.value as PromptConfig['answerLength'] })
            }
          >
            <option value="concise">Concise</option>
            <option value="normal">Normal</option>
            <option value="detailed">Detailed</option>
          </select>
        </label>
      </div>
    </section>
  );
}
