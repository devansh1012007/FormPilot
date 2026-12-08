import { describe, expect, it } from 'vitest';
import { NavigationManager } from '../../src/navigation/navigation-manager';
import type { NormalizedForm } from '../../src/shared/types';
import { makeForm, makeQuestion } from './helpers';

const formA: NormalizedForm = makeForm([[makeQuestion('q1')]]);
const formB: NormalizedForm = makeForm([[makeQuestion('q2'), makeQuestion('q3')]]);

/** Build a sendTab double replying per message type; records sent messages. */
function makeSendTab(replies: {
  navigate?: { ok: boolean; error?: string; result?: unknown };
  extract?: { ok: boolean; error?: string; form?: NormalizedForm };
}) {
  const sent: unknown[] = [];
  const sendTab = <T>(message: unknown): Promise<T> => {
    sent.push(message);
    const type = (message as { type: string }).type;
    if (type === 'NAVIGATE') {
      const reply = replies.navigate ?? { ok: true, result: { success: true } };
      return Promise.resolve(reply as T);
    }
    if (type === 'EXTRACT_FORM') {
      const reply = replies.extract ?? { ok: true, form: formB };
      return Promise.resolve(reply as T);
    }
    return Promise.reject(new Error(`unexpected message ${type}`));
  };
  return { sendTab, sent };
}

describe('NavigationManager.goNext', () => {
  it('sends NAVIGATE next, then re-extracts the form and returns both', async () => {
    const { sendTab, sent } = makeSendTab({
      navigate: { ok: true, result: { success: true, formChanged: true } },
      extract: { ok: true, form: formB },
    });
    const manager = new NavigationManager(sendTab);

    const outcome = await manager.goNext();

    expect(outcome.result.success).toBe(true);
    expect(outcome.form?.id).toBe(formB.id);
    expect(outcome.form?.sections[0]?.questions.map((q) => q.id)).toEqual(['q2', 'q3']);
    expect(sent).toEqual([
      { type: 'NAVIGATE', payload: { direction: 'next' } },
      { type: 'EXTRACT_FORM' },
    ]);
  });

  it('rejects with the content error when NAVIGATE replies ok:false', async () => {
    const { sendTab, sent } = makeSendTab({
      navigate: { ok: false, error: 'no next button' },
    });
    const manager = new NavigationManager(sendTab);

    await expect(manager.goNext()).rejects.toThrow('no next button');
    // No re-extraction happens after a failed navigation.
    expect(sent).toEqual([{ type: 'NAVIGATE', payload: { direction: 'next' } }]);
  });

  it('rejects when the post-navigation re-extraction replies ok:false', async () => {
    const { sendTab } = makeSendTab({
      navigate: { ok: true, result: { success: true } },
      extract: { ok: false, error: 'page exploded' },
    });
    const manager = new NavigationManager(sendTab);

    await expect(manager.goNext()).rejects.toThrow('page exploded');
  });
});

describe('NavigationManager.goPrevious', () => {
  it('sends NAVIGATE previous, then re-extracts the form', async () => {
    const { sendTab, sent } = makeSendTab({
      navigate: { ok: true, result: { success: true } },
      extract: { ok: true, form: formA },
    });
    const manager = new NavigationManager(sendTab);

    const outcome = await manager.goPrevious();

    expect(outcome.result.success).toBe(true);
    expect(outcome.form?.id).toBe(formA.id);
    expect(sent).toEqual([
      { type: 'NAVIGATE', payload: { direction: 'previous' } },
      { type: 'EXTRACT_FORM' },
    ]);
  });

  it('rejects with the content error when NAVIGATE replies ok:false', async () => {
    const { sendTab } = makeSendTab({
      navigate: { ok: false, error: 'no previous button' },
    });
    const manager = new NavigationManager(sendTab);

    await expect(manager.goPrevious()).rejects.toThrow('no previous button');
  });

  it('propagates sendTab rejections', async () => {
    const sendTab = <T>(): Promise<T> => Promise.reject(new Error('content script gone'));
    const manager = new NavigationManager(sendTab);
    await expect(manager.goNext()).rejects.toThrow('content script gone');
  });
});
