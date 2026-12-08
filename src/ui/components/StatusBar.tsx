/**
 * Section H (status) - Sticky status bar: session state chip, answered /
 * failed / total counts and the latest progress message.
 */
import { usePanel } from '../state/SessionContext';

/** Derive the counts to display from progress or the live question list. */
function deriveCounts(
  answeredFromProgress: number | undefined,
  failedFromProgress: number | undefined,
  totalFromProgress: number | undefined,
  statuses: string[],
): { answered: number; failed: number; total: number } {
  const answeredFromList = statuses.filter((status) => status === 'answered' || status === 'manual').length;
  const failedFromList = statuses.filter((status) => status === 'failed').length;
  return {
    answered: answeredFromProgress ?? answeredFromList,
    failed: failedFromProgress ?? failedFromList,
    total: totalFromProgress ?? statuses.length,
  };
}

/** Sticky bottom status bar. */
export function StatusBar() {
  const { state } = usePanel();
  const progress = state.progress;
  const statuses = state.questionOrder.map(
    (id) => state.questionUpdates[id]?.status ?? 'pending',
  );
  const counts = deriveCounts(
    progress?.answeredCount,
    progress?.failedCount,
    progress?.totalQuestions,
    statuses,
  );
  const stateKey = progress?.state ?? 'idle';

  return (
    <footer className="status-bar">
      <span className={`state-chip state-chip-${stateKey}`}>
        <span className="state-dot" />
        {progress ? stateKey.replace(/_/g, ' ') : 'no session'}
      </span>
      <span className="q-label">
        Answered {counts.answered} / Failed {counts.failed} / Total {counts.total}
      </span>
      {progress?.message && <span className="hint">{progress.message}</span>}
    </footer>
  );
}
