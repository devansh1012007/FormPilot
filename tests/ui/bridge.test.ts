/**
 * Bridge tests: sendMessage with and without a stubbed chrome runtime,
 * subscribe wiring, and the no-op panelStorage facade in plain jsdom.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  panelStorage,
  sendMessage,
  subscribe,
  type SimpleReply,
} from '../../src/ui/lib/bridge';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('sendMessage', () => {
  it('returns the background reply and never rejects when chrome is stubbed', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: async () => ({ ok: true, keys: [] }),
      },
    });

    const reply = await sendMessage<{ ok: boolean; keys: unknown[] }>({ type: 'GET_ANSWER_KEYS' });
    expect(reply).toEqual({ ok: true, keys: [] });
  });

  it('resolves { ok: false, error } when chrome is unavailable', async () => {
    const reply = await sendMessage<SimpleReply>({ type: 'PING' });
    expect(reply.ok).toBe(false);
    expect(typeof reply.error).toBe('string');
    expect((reply.error ?? '').length).toBeGreaterThan(0);
  });

  it('resolves { ok: false, error } instead of rejecting when the runtime throws', async () => {
    vi.stubGlobal('chrome', {
      runtime: {
        sendMessage: async () => {
          throw new Error('background exploded');
        },
      },
    });

    const reply = await sendMessage<SimpleReply>({ type: 'GET_SESSION_PROGRESS' });
    expect(reply.ok).toBe(false);
    expect(reply.error).toContain('background exploded');
  });
});

describe('subscribe', () => {
  it('forwards runtime messages to the handler and unsubscribes cleanly', () => {
    type RuntimeListener = (message: unknown, sender: unknown, sendResponse: (response?: unknown) => void) => void;
    const listeners: RuntimeListener[] = [];
    vi.stubGlobal('chrome', {
      runtime: {
        onMessage: {
          addListener: (listener: RuntimeListener) => {
            listeners.push(listener);
          },
          removeListener: (listener: RuntimeListener) => {
            const index = listeners.indexOf(listener);
            if (index >= 0) listeners.splice(index, 1);
          },
        },
      },
    });

    const received: unknown[] = [];
    const unsubscribe = subscribe((message) => {
      received.push(message);
    });

    expect(listeners).toHaveLength(1);
    listeners[0]({ type: 'PING' }, {}, () => undefined);
    expect(received).toEqual([{ type: 'PING' }]);

    unsubscribe();
    expect(listeners).toHaveLength(0);
  });

  it('returns a no-op unsubscribe when chrome is unavailable', () => {
    const unsubscribe = subscribe(() => undefined);
    expect(typeof unsubscribe).toBe('function');
    expect(() => unsubscribe()).not.toThrow();
  });
});

describe('panelStorage without chrome', () => {
  it('degrades to a no-op store', async () => {
    await expect(panelStorage.get('settings/session')).resolves.toBeUndefined();
    await expect(panelStorage.set('settings/session', { any: true })).resolves.toBeUndefined();
    await expect(panelStorage.remove('settings/session')).resolves.toBeUndefined();
    await expect(panelStorage.keys('memory/')).resolves.toEqual([]);
  });
});
