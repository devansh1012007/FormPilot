/**
 * Section I - Question review list: one card per question in stable
 * (insertion) order, live-updated as automation progresses. Subscribes to the
 * session once and passes the re-answer handler down to the cards.
 */
import { usePanel, type QuestionUpdateEntry } from '../state/SessionContext';
import { useSession } from '../hooks/useSession';
import { QuestionReviewCard } from './QuestionReviewCard';

/** Live question review list. */
export function QuestionReviewList() {
  const { state } = usePanel();
  const { reanswer } = useSession();

  const entries = state.questionOrder
    .map((id) => state.questionUpdates[id])
    .filter((entry): entry is QuestionUpdateEntry => entry !== undefined);

  return (
    <section className="card">
      <h2 className="card-title">Questions</h2>
      {entries.length === 0 ? (
        <p className="empty-note">No questions yet. Start a session to see live updates.</p>
      ) : (
        <div className="question-list">
          {entries.map((entry) => (
            <QuestionReviewCard
              key={entry.question.id}
              entry={entry}
              onReanswer={(questionId, manualValue) => void reanswer(questionId, manualValue)}
            />
          ))}
        </div>
      )}
    </section>
  );
}
