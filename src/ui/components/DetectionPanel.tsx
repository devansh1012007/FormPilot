/**
 * Section A - Form detection: platform, form title, current section,
 * question count, detection confidence, adapter version and the supported
 * platform capabilities.
 */
import { usePanel } from '../state/SessionContext';
import { ADAPTER_CAPABILITY_LABELS } from '../lib/display';

/** Detection summary card. */
export function DetectionPanel() {
  const { state } = usePanel();
  const { detection, formInfo } = state;

  if (!detection) {
    return (
      <section className="card">
        <h2 className="card-title">Form detection</h2>
        <p className="empty-note">
          {state.detecting ? 'Detecting form on the active page...' : 'No form detected on this page yet.'}
        </p>
      </section>
    );
  }

  const confidence = Math.round(detection.confidence * 100);

  return (
    <section className="card">
      <h2 className="card-title">Form detection</h2>
      <dl className="info-grid">
        <dt>Platform</dt>
        <dd>{detection.platform || '—'}</dd>
        <dt>Form title</dt>
        <dd>{formInfo.title ?? detection.formTitle ?? '—'}</dd>
        <dt>Current section</dt>
        <dd>{formInfo.sectionTitle ?? '—'}</dd>
        <dt>Questions</dt>
        <dd>{formInfo.questionCount > 0 ? formInfo.questionCount : '—'}</dd>
        <dt>Confidence</dt>
        <dd>{confidence}%</dd>
        <dt>Adapter</dt>
        <dd>{formInfo.adapterVersion ?? '—'}</dd>
      </dl>
      {detection.detected ? null : (
        <p className="hint">Detection ran but no supported form was recognized on this page.</p>
      )}
      <div className="card-section">
        <div className="badge-list">
          {ADAPTER_CAPABILITY_LABELS.map(({ key, label }) => {
            const on = formInfo.capabilities?.[key] === true;
            return (
              <span key={key} className={`badge ${on ? 'badge-on' : 'badge-off'}`}>
                {label}
              </span>
            );
          })}
        </div>
        {!formInfo.capabilities && (
          <p className="hint">Capability details require a successfully extracted form.</p>
        )}
      </div>
    </section>
  );
}
