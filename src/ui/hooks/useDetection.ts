/**
 * Form detection hook: triggers DETECT_FORM on mount and on manual refresh,
 * and keeps the panel state in sync with detection replies and
 * DETECTION_RESULT broadcasts.
 */
import { useCallback, useEffect } from 'react';
import { sendMessage, subscribe, type DetectionReply } from '../lib/bridge';
import { usePanel } from '../state/SessionContext';

/** Detection controls and busy flag for the panel header. */
export function useDetection(): { refresh: () => Promise<void>; detecting: boolean } {
  const { state, dispatch } = usePanel();

  const refresh = useCallback(async () => {
    dispatch({ type: 'SET_DETECTING', detecting: true });
    try {
      const reply = await sendMessage<DetectionReply>({ type: 'DETECT_FORM' });
      dispatch({
        type: 'SET_DETECTION',
        detection: reply.detection ?? null,
        form: reply.form ?? null,
      });
    } finally {
      dispatch({ type: 'SET_DETECTING', detecting: false });
    }
  }, [dispatch]);

  useEffect(() => {
    void refresh();
    const unsubscribe = subscribe((message) => {
      if (message.type === 'DETECTION_RESULT') {
        dispatch({
          type: 'SET_DETECTION',
          detection: message.payload,
          form: message.payload.form ?? null,
        });
      }
    });
    return unsubscribe;
  }, [refresh, dispatch]);

  return { refresh, detecting: state.detecting };
}
