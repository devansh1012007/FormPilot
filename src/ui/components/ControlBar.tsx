/**
 * Section H - Controls: the confidence threshold slider and the
 * Start / Pause / Resume / Stop buttons with enabled states derived from the
 * current session state.
 */
import { usePanel } from '../state/SessionContext';
import { useSession } from '../hooks/useSession';

const MIN_THRESHOLD = 0.5;
const MAX_THRESHOLD = 1;

/** Session control card. */
export function ControlBar() {
  const { state, patchSettings } = usePanel();
  const { start, pause, resume, stop } = useSession();
  const settings = state.settings;
  const sessionState = state.progress?.state ?? 'idle';

  const canStart = !state.progress || sessionState === 'idle' || sessionState === 'done' || sessionState === 'error';
  const canPause = sessionState === 'running';
  const canResume = sessionState === 'paused';
  const canStop =
    sessionState === 'running' ||
    sessionState === 'paused' ||
    sessionState === 'awaiting_review' ||
    sessionState === 'submitting';

  return (
    <section className="card">
      <h2 className="card-title">Controls</h2>
      <label className="field-row grow">
        <span className="row-between">
          <span className="q-label">Confidence threshold</span>
          <span className="q-label">{settings.confidenceThreshold.toFixed(2)}</span>
        </span>
        <input
          type="range"
          min={MIN_THRESHOLD}
          max={MAX_THRESHOLD}
          step={0.05}
          value={settings.confidenceThreshold}
          onChange={(event) => patchSettings({ confidenceThreshold: Number(event.target.value) })}
        />
        <span className="hint">Answers below this confidence are marked for review.</span>
      </label>
      <div className="card-section btn-row">
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canStart}
          onClick={() => void start(settings)}
        >
          Start
        </button>
        <button type="button" className="btn" disabled={!canPause} onClick={() => void pause()}>
          Pause
        </button>
        <button type="button" className="btn" disabled={!canResume} onClick={() => void resume()}>
          Resume
        </button>
        <button type="button" className="btn btn-danger" disabled={!canStop} onClick={() => void stop()}>
          Stop
        </button>
      </div>
    </section>
  );
}
