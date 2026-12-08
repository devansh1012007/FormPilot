import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ContentReply } from '../../src/content/content-entry';
import { loadFixture } from './fixtures';

type RuntimeListener = (
  message: unknown,
  sender: unknown,
  sendResponse: (response?: unknown) => void,
) => boolean | void;

const listeners: RuntimeListener[] = [];

// Stub the extension runtime before the content entry module is imported
// so the module-level guard registers its listener.
vi.stubGlobal('chrome', {
  runtime: {
    onMessage: {
      addListener: (listener: RuntimeListener): void => {
        listeners.push(listener);
      },
      removeListener: (): void => undefined,
    },
  },
});

type ContentEntryModule = typeof import('../../src/content/content-entry');
let entry: ContentEntryModule;

beforeAll(async () => {
  entry = await import('../../src/content/content-entry');
});

describe('content-entry bootstrap', () => {
  beforeEach(() => {
    loadFixture('native-form');
  });

  it('registers an async runtime message listener', () => {
    expect(listeners).toHaveLength(1);
  });

  it('replies to PING with the content platform marker', async () => {
    await expect(entry.handleMessage({ type: 'PING' })).resolves.toEqual({
      ok: true,
      platform: 'content',
    });
  });

  it('answers through sendResponse and returns true to keep the channel open', async () => {
    const listener = listeners[0];
    const reply = await new Promise<unknown>((resolve) => {
      const returned = listener({ type: 'PING' }, {}, (response) => resolve(response));
      expect(returned).toBe(true);
    });
    expect(reply).toEqual({ ok: true, platform: 'content' });
  });

  it('rejects unknown message types', async () => {
    await expect(entry.handleMessage({ type: 'NOT_A_MESSAGE' })).resolves.toEqual({
      ok: false,
      error: 'unknown message type',
    });
  });

  it('runs a full detect -> extract -> fill -> validate -> navigate -> submit flow', async () => {
    const detect = (await entry.handleMessage({ type: 'DETECT_FORM' })) as ContentReply;
    expect(detect.ok).toBe(true);
    expect(detect.detection?.detected).toBe(true);
    expect(detect.detection?.platform).toBe('generic-web');
    expect(detect.detection?.adapterId).toBe('generic-web');

    const extract = (await entry.handleMessage({ type: 'EXTRACT_FORM' })) as ContentReply;
    expect(extract.ok).toBe(true);
    expect(extract.form?.platform).toBe('generic-web');
    expect(extract.form?.sections[0].questions.map((question) => question.id)).toContain('fullname');

    const fill = (await entry.handleMessage({
      type: 'FILL_FIELD',
      payload: {
        questionId: 'fullname',
        answer: {
          questionId: 'fullname',
          questionTitle: 'Full name',
          value: 'Ada Lovelace',
          source: 'manual',
          confidence: 1,
        },
      },
    })) as ContentReply;
    expect(fill.ok).toBe(true);
    expect(fill.result).toMatchObject({ questionId: 'fullname', success: true, verified: true });
    expect((document.getElementById('fullname') as HTMLInputElement).value).toBe('Ada Lovelace');

    const validate = (await entry.handleMessage({
      type: 'VALIDATE_FIELD',
      payload: { questionId: 'fullname' },
    })) as ContentReply;
    expect(validate.ok).toBe(true);
    expect(validate.result).toMatchObject({ questionId: 'fullname', valid: true });

    const state = (await entry.handleMessage({ type: 'GET_FORM_STATE' })) as ContentReply;
    expect(state.ok).toBe(true);
    expect(state.state).toMatchObject({ totalSections: 1, canGoNext: true, canSubmit: true });

    const navigation = (await entry.handleMessage({
      type: 'NAVIGATE',
      payload: { direction: 'next' },
    })) as ContentReply;
    expect(navigation.ok).toBe(true);
    expect(navigation.result).toMatchObject({ success: true });
    expect((document.getElementById('next-btn') as HTMLElement).dataset.clicked).toBe('1');

    const submission = (await entry.handleMessage({ type: 'SUBMIT_FORM' })) as ContentReply;
    expect(submission.ok).toBe(true);
    expect(submission.result).toMatchObject({ success: true });
    expect((document.getElementById('submit-btn') as HTMLElement).dataset.clicked).toBe('1');
  });

  it('fails gracefully when the question is unknown', async () => {
    await entry.handleMessage({ type: 'DETECT_FORM' });
    await entry.handleMessage({ type: 'EXTRACT_FORM' });

    const fill = (await entry.handleMessage({
      type: 'FILL_FIELD',
      payload: { questionId: 'does-not-exist', answer: undefined },
    })) as ContentReply;

    expect(fill.ok).toBe(false);
    expect(fill.error).toBe('question not found');
  });
});
