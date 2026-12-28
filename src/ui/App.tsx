/**
 * FormPilot side panel layout: sticky header with title, refresh and session
 * state; a scrollable column of sections A-I; and a sticky status bar at the
 * bottom.
 */
import { PanelProvider, usePanel } from './state/SessionContext';
import { useDetection } from './hooks/useDetection';
import { DetectionPanel } from './components/DetectionPanel';
import { ExecutionModePanel } from './components/ExecutionModePanel';
import { AnswerSourcesPanel } from './components/AnswerSourcesPanel';
import { MemoryFilesPanel } from './components/MemoryFilesPanel';
import { ProviderPanel } from './components/ProviderPanel';
import { PromptEditorPanel } from './components/PromptEditorPanel';
import { NavigationPanel } from './components/NavigationPanel';
import { SubmissionPanel } from './components/SubmissionPanel';
import { ControlBar } from './components/ControlBar';
import { StatusBar } from './components/StatusBar';
import { QuestionReviewList } from './components/QuestionReviewList';
import { ResumeProfilesPanel } from './components/ResumeProfilesPanel';
import { AttentionBell } from './components/AttentionBell';

/** Sticky panel header: title, session state chip and refresh button. */
function AppHeader() {
  const { state } = usePanel();
  const { refresh, detecting } = useDetection();
  const sessionState = state.progress?.state ?? 'idle';

  return (
    <header className="app-header">
      <span className="app-title">FormPilot</span>
      <span className={`state-chip state-chip-${sessionState}`}>
        <span className="state-dot" />
        {sessionState.replace(/_/g, ' ')}
      </span>
      <AttentionBell />
      <button type="button" className="btn btn-small" onClick={() => void refresh()} disabled={detecting}>
        {detecting ? (
          <>
            <span className="spinner" aria-hidden="true" />
            Detecting
          </>
        ) : (
          'Refresh'
        )}
      </button>
    </header>
  );
}

/** Root layout of the side panel. */
export function App() {
  return (
    <PanelProvider>
      <div className="app">
        <AppHeader />
        <main className="app-body">
          <DetectionPanel />
          <ResumeProfilesPanel />
          <ExecutionModePanel />
          <AnswerSourcesPanel />
          <MemoryFilesPanel />
          <ProviderPanel />
          <PromptEditorPanel />
          <NavigationPanel />
          <SubmissionPanel />
          <ControlBar />
          <QuestionReviewList />
        </main>
        <StatusBar />
      </div>
    </PanelProvider>
  );
}
