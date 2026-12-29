/**
 * Session control hook: wires Start / Pause / Resume / Stop / Re-answer to
 * background messages and subscribes to SESSION_UPDATE, SESSION_ENDED and
 * QUESTION_UPDATE broadcasts, dispatching them into the panel state.
 */
import { useCallback, useEffect } from 'react';
import { sendMessage, subscribe, type SessionProgressReply, type SimpleReply } from '../lib/bridge';
import { usePanel } from '../state/SessionContext';
import type { SessionConfig } from '../../shared/messaging';

/** Session control surface for the panel. */
export function useSession(): {
  start: (config: SessionConfig) => Promise<void>;
  pause: () => Promise<void>;
  resume: () => Promise<void>;
  stop: () => Promise<void>;
  reanswer: (questionId: string, manualValue?: string) => Promise<boolean>;
} {
  const { dispatch } = usePanel();

  useEffect(() => {
    // Sync with a session that may already be running when the panel opens.
    let cancelled = false;
    void (async () => {
      const reply = await sendMessage<SessionProgressReply>({ type: 'GET_SESSION_PROGRESS' });
      if (!cancelled && reply.ok && reply.progress) {
        dispatch({ type: 'SESSION_UPDATE', payload: reply.progress });
      }
    })();

    const unsubscribe = subscribe((message) => {
      if (message.type === 'SESSION_UPDATE') {
        dispatch({ type: 'SESSION_UPDATE', payload: message.payload });
      } else if (message.type === 'SESSION_ENDED') {
        dispatch({ type: 'SESSION_ENDED', payload: message.payload });
      } else if (message.type === 'QUESTION_UPDATE') {
        dispatch({ type: 'QUESTION_UPDATE', payload: message.payload });
      }
    });

    return () => {
      cancelled = true;
      unsubscribe();
    };
  }, [dispatch]);

  const start = useCallback(async (config: SessionConfig) => {
    dispatch({ type: 'RESET_SESSION' });
    await sendMessage({ type: 'START_SESSION', payload: config });
  }, []);

  const pause = useCallback(async () => {
    await sendMessage({ type: 'PAUSE_SESSION' });
  }, []);

  const resume = useCallback(async () => {
    await sendMessage({ type: 'RESUME_SESSION' });
  }, []);

  const stop = useCallback(async () => {
    await sendMessage({ type: 'STOP_SESSION' });
  }, []);

  const reanswer = useCallback(async (questionId: string, manualValue?: string) => {
    const reply = await sendMessage<SimpleReply>({
      type: 'REANSWER_QUESTION',
      payload:
        manualValue !== undefined ? { questionId, manualValue } : { questionId },
    });
    return reply.ok;
  }, []);

  return { start, pause, resume, stop, reanswer };
}
