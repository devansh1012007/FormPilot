import { describe, expect, it } from 'vitest';
import {
  CAPTCHA_DETECTED_REASON,
  SubmissionController,
  detectCaptchaSignals,
} from '../../src/submission/submission-controller';
import type { SubmissionConfig } from '../../src/shared/messaging';
import type { SubmissionResult } from '../../src/shared/types';
import { singleSectionState } from './helpers';

function submissionConfig(overrides: Partial<SubmissionConfig> = {}): SubmissionConfig {
  return { mode: 'automatic', reviewBeforeSubmit: false, requireAllAnswered: false, ...overrides };
}

/** Fake document exposing only querySelectorAll lengths per selector. */
function fakeDoc(lengths: Record<string, number>): {
  querySelectorAll: (selector: string) => { length: number };
} {
  return {
    querySelectorAll: (selector: string) => ({ length: lengths[selector] ?? 0 }),
  };
}

describe('SubmissionController.preflight', () => {
  it('blocks when requireAllAnswered is set and required questions remain', async () => {
    const controller = new SubmissionController(<T>() => Promise.resolve({} as T));
    const state = singleSectionState({ requiredRemaining: 2 });
    const outcome = await controller.preflight(
      state,
      [],
      submissionConfig({ requireAllAnswered: true }),
    );
    expect(outcome.allowed).toBe(false);
    expect(outcome.reason).toMatch(/2 required question/i);
  });

  it('allows unanswered required questions when requireAllAnswered is false', async () => {
    const controller = new SubmissionController(<T>() => Promise.resolve({} as T));
    const state = singleSectionState({ requiredRemaining: 2 });
    const outcome = await controller.preflight(state, [], submissionConfig());
    expect(outcome.allowed).toBe(true);
  });

  it('blocks when validation issues exist', async () => {
    const controller = new SubmissionController(<T>() => Promise.resolve({} as T));
    const state = singleSectionState();
    const outcome = await controller.preflight(
      state,
      [{ questionId: 'q1', message: 'Required question "Name" is unanswered' }],
      submissionConfig(),
    );
    expect(outcome.allowed).toBe(false);
    expect(outcome.reason).toMatch(/validation issue/i);
    expect(outcome.reason).toMatch(/unanswered/);
  });

  it('blocks with the captcha reason when the caller reports captcha signals', async () => {
    const controller = new SubmissionController(<T>() => Promise.resolve({} as T));
    const state = singleSectionState();
    const outcome = await controller.preflight(state, [], submissionConfig(), true);
    expect(outcome.allowed).toBe(false);
    expect(outcome.reason).toBe(CAPTCHA_DETECTED_REASON);
  });

  it('allows a clean automatic submission', async () => {
    const controller = new SubmissionController(<T>() => Promise.resolve({} as T));
    const state = singleSectionState({ requiredRemaining: 0 });
    const outcome = await controller.preflight(
      state,
      [],
      submissionConfig({ requireAllAnswered: true }),
    );
    expect(outcome).toEqual({ allowed: true });
  });
});

describe('SubmissionController.submit', () => {
  it('forwards SUBMIT_FORM and returns the content result', async () => {
    const sent: unknown[] = [];
    const result: SubmissionResult = { success: true, confirmedUrl: 'https://x.test/done' };
    const sendTab = <T>(message: unknown): Promise<T> => {
      sent.push(message);
      return Promise.resolve({ ok: true, result } as T);
    };
    const controller = new SubmissionController(sendTab);

    await expect(controller.submit()).resolves.toEqual(result);
    expect(sent).toEqual([{ type: 'SUBMIT_FORM' }]);
  });

  it('rejects with the error message on an ok:false reply', async () => {
    const sendTab = <T>(): Promise<T> => Promise.resolve({ ok: false, error: 'host refused' } as T);
    const controller = new SubmissionController(sendTab);
    await expect(controller.submit()).rejects.toThrow('host refused');
  });

  it('rejects when the content script throws', async () => {
    const sendTab = <T>(): Promise<T> => Promise.reject(new Error('tab went away'));
    const controller = new SubmissionController(sendTab);
    await expect(controller.submit()).rejects.toThrow('tab went away');
  });
});

describe('detectCaptchaSignals', () => {
  it('returns false for a null document (no DOM in the service worker)', () => {
    expect(detectCaptchaSignals(null)).toBe(false);
  });

  it('detects recaptcha and hcaptcha iframes', () => {
    expect(detectCaptchaSignals(fakeDoc({ 'iframe[src*="recaptcha"]': 1 }))).toBe(true);
    expect(detectCaptchaSignals(fakeDoc({ 'iframe[src*="hcaptcha"]': 2 }))).toBe(true);
  });

  it('detects captcha markers by class or id', () => {
    expect(detectCaptchaSignals(fakeDoc({ '[class*="captcha" i]': 1 }))).toBe(true);
    expect(detectCaptchaSignals(fakeDoc({ '[id*="captcha" i]': 3 }))).toBe(true);
  });

  it('returns false for a page without protection markers', () => {
    expect(detectCaptchaSignals(fakeDoc({}))).toBe(false);
  });

  it('never throws when querySelectorAll throws for a selector', () => {
    const doc = {
      querySelectorAll: (): { length: number } => {
        throw new Error('invalid selector');
      },
    };
    expect(detectCaptchaSignals(doc)).toBe(false);
  });
});
