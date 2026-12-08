/**
 * Section B - Execution mode: Non-AI / AI / Hybrid radio selector.
 */
import { usePanel } from '../state/SessionContext';
import type { SessionConfig } from '../../shared/messaging';

const MODES: ReadonlyArray<{ value: SessionConfig['executionMode']; label: string; hint: string }> = [
  { value: 'non-ai', label: 'Non-AI', hint: 'Only the imported answer key and memory files. No model calls.' },
  { value: 'ai', label: 'AI', hint: 'The AI provider answers every question.' },
  { value: 'hybrid', label: 'Hybrid', hint: 'Answer key and memory first; AI fills the gaps.' },
];

/** Execution mode selector card. */
export function ExecutionModePanel() {
  const { state, patchSettings } = usePanel();
  const current = state.settings.executionMode;

  return (
    <section className="card">
      <h2 className="card-title">Execution mode</h2>
      <div className="radio-group">
        {MODES.map((mode) => (
          <label key={mode.value}>
            <input
              type="radio"
              name="execution-mode"
              value={mode.value}
              checked={current === mode.value}
              onChange={() => patchSettings({ executionMode: mode.value })}
            />
            <span>
              {mode.label}
              <span className="item-sub">{mode.hint}</span>
            </span>
          </label>
        ))}
      </div>
    </section>
  );
}
