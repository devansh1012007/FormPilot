/**
 * Submission control. The background layer never touches the DOM, so the
 * controller refuses automatic submission whenever the CALLER reports
 * CAPTCHA / anti-automation signals: FormPilot never bypasses CAPTCHA or
 * host-side protections. Manual submission mode is enforced one level up by
 * the session manager (it simply never calls submit()).
 */
import type { SubmissionConfig } from '../shared/messaging';
import type { FormState, SubmissionResult } from '../shared/types';
import type { ValidationIssue } from '../validation/answer-validator';

/** Reason string used when automatic submission is refused due to CAPTCHA. */
export const CAPTCHA_DETECTED_REASON = 'captcha detected';

/** Selectors that indicate CAPTCHA or other anti-automation protection. */
const CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]',
  'iframe[src*="hcaptcha"]',
  '[class*="captcha" i]',
  '[id*="captcha" i]',
];

/** Reply envelope used by the content-script SUBMIT_FORM handler. */
interface SubmitReply {
  ok: boolean;
  error?: string;
  result?: SubmissionResult;
}

/**
 * Result of a preflight check. When `allowed` is false, `reason` explains why
 * automatic submission must not proceed.
 */
export interface PreflightOutcome {
  allowed: boolean;
  reason?: string;
}

/**
 * Checks a document-like object for common CAPTCHA / anti-automation markers.
 *
 * @param doc - Anything exposing `querySelectorAll` (e.g. a Document or an
 * Element). Pass the live page document from a context that has DOM access.
 * `null` (e.g. the service worker, which has no DOM) never reports signals.
 * @returns true when at least one protection marker is present; callers must
 * then REFUSE automatic submission.
 */
export function detectCaptchaSignals(
  doc: { querySelectorAll(selector: string): { length: number } } | null,
): boolean {
  if (!doc) return false;
  return CAPTCHA_SELECTORS.some((selector) => {
    try {
      return doc.querySelectorAll(selector).length > 0;
    } catch {
      return false;
    }
  });
}

/**
 * Drives form submission through the content script. The `sendTab` dependency
 * is injected so the class is unit-testable without chrome.
 */
export class SubmissionController {
  /**
   * @param sendTab - Bound sender that delivers a message to the content
   * script of the session's tab and resolves with its reply.
   */
  constructor(private readonly sendTab: <T>(message: unknown) => Promise<T>) {}

  /**
   * Decide whether automatic submission is allowed.
   *
   * Blocked when:
   * - `config.requireAllAnswered` is set and required questions are still
   *   unanswered (`state.requiredRemaining > 0`), or
   * - any validation issues exist, or
   * - the caller-supplied `captchaDetected` flag is true (never bypass
   *   CAPTCHA / host-side anti-automation protections).
   *
   * @param state - Current form state from GET_FORM_STATE.
   * @param issues - Validation issues computed for the current answers.
   * @param config - Submission configuration for this session.
   * @param captchaDetected - Supplied by the caller (the background has no
   * DOM; see {@link detectCaptchaSignals}). Defaults to false.
   */
  async preflight(
    state: FormState,
    issues: ValidationIssue[],
    config: SubmissionConfig,
    captchaDetected = false,
  ): Promise<PreflightOutcome> {
    if (captchaDetected) {
      return { allowed: false, reason: CAPTCHA_DETECTED_REASON };
    }
    if (config.requireAllAnswered && state.requiredRemaining > 0) {
      return {
        allowed: false,
        reason: `${state.requiredRemaining} required question(s) still unanswered`,
      };
    }
    if (issues.length > 0) {
      return {
        allowed: false,
        reason: `${issues.length} validation issue(s): ${issues
          .map((issue) => issue.message)
          .join('; ')}`,
      };
    }
    return { allowed: true };
  }

  /**
   * Send SUBMIT_FORM to the content script and return its result.
   * Rejects with the content script's error when the reply is `{ ok: false }`.
   * Callers must run {@link preflight} first; manual submission mode is
   * enforced by never calling this method.
   */
  async submit(): Promise<SubmissionResult> {
    const reply = await this.sendTab<SubmitReply>({ type: 'SUBMIT_FORM' });
    if (!reply || reply.ok === false) {
      throw new Error(reply?.error ?? 'SUBMIT_FORM failed');
    }
    return (
      reply.result ?? { success: false, message: 'content script returned no submission result' }
    );
  }
}
