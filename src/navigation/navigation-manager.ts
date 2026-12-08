/**
 * Navigation orchestration between the background session manager and the
 * content script. Per the spec, every successful navigation MUST be followed
 * by a fresh EXTRACT_FORM so the page is re-scanned (conditional questions,
 * dynamic sections) before answering continues. The newly extracted form is
 * surfaced alongside the navigation result.
 */
import type { ExtensionMessage } from '../shared/messaging';
import type { NavigationResult, NormalizedForm } from '../shared/types';

/** Outcome of a successful navigation: the raw result plus the re-scanned form. */
export interface NavigationOutcome {
  /** Raw navigation result reported by the content adapter. */
  result: NavigationResult;
  /** Form re-extracted after the navigation completed, when available. */
  form?: NormalizedForm;
}

/** Reply envelope used by every content-script handler. */
interface ContentReply {
  ok: boolean;
  error?: string;
  result?: NavigationResult;
  form?: NormalizedForm;
}

/**
 * Sends NAVIGATE messages to a tab's content script and re-extracts the form
 * after each successful move. The `sendTab` dependency is injected so the
 * class is unit-testable without chrome.
 */
export class NavigationManager {
  /**
   * @param sendTab - Bound sender that delivers a message to the content
   * script of the session's tab and resolves with its reply.
   */
  constructor(private readonly sendTab: <T>(message: unknown) => Promise<T>) {}

  /**
   * Move to the next section, then re-extract the form.
   * Rejects with the content script's error when the reply is `{ ok: false }`.
   */
  async goNext(): Promise<NavigationOutcome> {
    return this.navigate('next');
  }

  /**
   * Move to the previous section, then re-extract the form.
   * Rejects with the content script's error when the reply is `{ ok: false }`.
   */
  async goPrevious(): Promise<NavigationOutcome> {
    return this.navigate('previous');
  }

  /** Shared implementation for both navigation directions. */
  private async navigate(direction: 'next' | 'previous'): Promise<NavigationOutcome> {
    const message: ExtensionMessage = { type: 'NAVIGATE', payload: { direction } };
    const navigateReply = await this.sendTab<ContentReply>(message);
    if (!navigateReply || navigateReply.ok === false) {
      throw new Error(navigateReply?.error ?? `NAVIGATE ${direction} failed`);
    }
    const result: NavigationResult =
      navigateReply.result ?? { success: true, message: `moved ${direction}` };

    // Spec: always re-scan the page after a successful navigation.
    const extractReply = await this.sendTab<ContentReply>({ type: 'EXTRACT_FORM' });
    if (!extractReply || extractReply.ok === false) {
      throw new Error(extractReply?.error ?? 're-scan after navigation failed');
    }
    return { result, form: extractReply.form };
  }
}
