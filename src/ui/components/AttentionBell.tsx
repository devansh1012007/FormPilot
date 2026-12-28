/**
 * Side-panel human-handoff alert. The MV3 service worker also raises a native
 * Brave notification when CAPTCHA, login or verification gates are detected.
 */
import { useEffect, useState } from 'react';
import type { AttentionNotice } from '../../shared/types';
import type { ExtensionMessage } from '../../shared/messaging';
import { sendMessage, subscribe } from '../lib/bridge';

interface AttentionReply {
  ok: boolean;
  notice?: AttentionNotice;
}

export function AttentionBell() {
  const [notice, setNotice] = useState<AttentionNotice | null>(null);
  const [expanded, setExpanded] = useState(false);

  useEffect(() => {
    let active = true;
    void sendMessage<AttentionReply>({ type: 'GET_ATTENTION_NOTICE' }).then((reply) => {
      if (active) setNotice(reply.notice ?? null);
    });
    const unsubscribe = subscribe((message: ExtensionMessage) => {
      if (message.type === 'ATTENTION_EVENT') {
        setNotice(message.payload);
        setExpanded(true);
      }
    });
    return () => { active = false; unsubscribe(); };
  }, []);

  const clear = async () => {
    await sendMessage({ type: 'CLEAR_ATTENTION_NOTICE' });
    setNotice(null);
    setExpanded(false);
  };

  return (
    <div className="attention-bell">
      <button
        type="button"
        className="btn btn-small"
        aria-label={notice ? 'Attention alert: ' + notice.title : 'No attention alerts'}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
      >
        <span className="attention-bell-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
            <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9" />
            <path d="M10 21h4" />
          </svg>
        </span>
        Notifications{notice ? ' • 1' : ''}
      </button>
      {expanded && notice && (
        <div className="banner banner-error">
          <strong>{notice.title}</strong>
          <p>{notice.message}</p>
          <a href={notice.url} target="_blank" rel="noreferrer">Open application page</a>
          <button type="button" className="btn btn-small" onClick={() => void clear()}>Dismiss</button>
        </div>
      )}
    </div>
  );
}
