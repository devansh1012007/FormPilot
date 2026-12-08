/**
 * Internal HTTP machinery shared by every inference provider.
 *
 * Wraps the global fetch API with:
 *  - per-attempt AbortController timeouts (default 30 000 ms),
 *  - exponential-backoff retries (withRetry) for network errors, timeouts,
 *    HTTP 429 and HTTP 5xx responses,
 *  - no retries for other 4xx responses,
 *  - redacted, human-readable error messages that never contain API keys.
 *
 * This module is provider-internal; it is deliberately not re-exported from
 * ./index so the public surface stays limited to the provider contract.
 */
import { redact } from '../shared/logging';
import { truncate, withRetry } from '../shared/utils';

/** Default request timeout applied when a provider config omits timeoutMs. */
export const DEFAULT_TIMEOUT_MS = 30_000;
/** Default retry count applied when a provider config omits maxRetries. */
export const DEFAULT_MAX_RETRIES = 2;
/** Base delay of the exponential retry backoff, in milliseconds. */
const RETRY_DELAY_MS = 200;
/** Multiplier of the exponential retry backoff. */
const RETRY_BACKOFF = 2;

/** A provider HTTP request: method plus an optional JSON-serializable body. */
export interface JsonRequest {
  method: 'GET' | 'POST';
  body?: unknown;
}

/** Per-request options: extra headers, timeout and retry budget. */
export interface RequestOptions {
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * Error raised for failed provider HTTP requests. `retryable` documents
 * whether the failure class may be retried (network errors, timeouts,
 * HTTP 429 and HTTP 5xx).
 */
export class HttpError extends Error {
  /** HTTP status code; 0 when the request never completed. */
  readonly status: number;
  /** Whether this failure class may be retried. */
  readonly retryable: boolean;

  constructor(message: string, status: number, retryable: boolean) {
    super(redact(message) as string);
    this.name = 'HttpError';
    this.status = status;
    this.retryable = retryable;
  }
}

/** Redact secret-looking query parameters (key=, api_key=, token=, ...) from a URL. */
export function sanitizeUrl(url: string): string {
  return url.replace(
    /([?&](?:key|api[-_]?key|apikey|token|access[-_]?token|client[-_]?secret|sig|signature)=)[^&]*/gi,
    '$1[REDACTED]',
  );
}

/** Format any thrown value into a redacted, single-line error message. */
export function formatError(error: unknown): string {
  const raw = error instanceof Error ? error.message : String(error);
  return redact(raw) as string;
}

/** A decoded image payload: a MIME type plus raw base64 data. */
export interface ImagePayload {
  mimeType: string;
  data: string;
}

/**
 * Parse an image given either as a data: URL or as raw base64 into its MIME
 * type and base64 data. Raw base64 input is assumed to be PNG.
 */
export function parseImageDataUrl(input: string): ImagePayload {
  const trimmed = input.trim();
  const match = /^data:([^;,]*)(;base64)?,([\s\S]*)$/.exec(trimmed);
  if (match) {
    return { mimeType: match[1] !== '' ? match[1] : 'image/png', data: match[3] ?? '' };
  }
  return { mimeType: 'image/png', data: trimmed };
}

/** Convert base64 image data into a data: URL for OpenAI-style payloads. */
export function toDataUrl(input: string): string {
  const trimmed = input.trim();
  if (trimmed.startsWith('data:')) return trimmed;
  const { mimeType, data } = parseImageDataUrl(trimmed);
  return `data:${mimeType};base64,${data}`;
}

/** Internal result type that lets non-retryable failures bypass withRetry. */
type AttemptOutcome<T> = { ok: true; value: T } | { ok: false; error: HttpError };

/**
 * Perform a JSON HTTP request with timeout and retry semantics.
 *
 * Retries (exponential backoff, defaults 2 retries after the first attempt)
 * cover network errors, timeouts, HTTP 429 and HTTP 5xx; other 4xx responses
 * fail fast without retrying. Responses are parsed as JSON.
 */
export async function requestJson<T>(url: string, request: JsonRequest, options: RequestOptions = {}): Promise<T> {
  const outcome = await withRetry(
    async (): Promise<AttemptOutcome<T>> => {
      try {
        return { ok: true, value: await attemptRequest<T>(url, request, options) };
      } catch (error) {
        if (error instanceof HttpError && !error.retryable) {
          // Returning instead of throwing keeps withRetry from retrying.
          return { ok: false, error };
        }
        throw error;
      }
    },
    { retries: options.maxRetries ?? DEFAULT_MAX_RETRIES, delayMs: RETRY_DELAY_MS, backoff: RETRY_BACKOFF },
  );
  if (!outcome.ok) throw outcome.error;
  return outcome.value;
}

/** Run one fetch attempt with an AbortController-enforced timeout. */
async function attemptRequest<T>(url: string, request: JsonRequest, options: RequestOptions): Promise<T> {
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;

  const headers: Record<string, string> = {};
  if (request.body !== undefined) headers['content-type'] = 'application/json';
  Object.assign(headers, options.headers);

  const fetchPromise: Promise<Response> = fetch(url, {
    method: request.method,
    headers,
    body: request.body === undefined ? undefined : JSON.stringify(request.body),
    signal: controller.signal,
  });
  // An aborted fetch rejects a tick after the timeout fires; swallow that late
  // rejection so the race below never produces an unhandled rejection.
  fetchPromise.catch(() => undefined);

  try {
    const response = await Promise.race([
      fetchPromise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new HttpError(`Request to ${sanitizeUrl(url)} timed out after ${timeoutMs}ms`, 0, true));
        }, timeoutMs);
      }),
    ]);
    return await parseResponse<T>(response, url, request.method);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** Validate a response and decode its JSON body. */
async function parseResponse<T>(response: Response, url: string, method: string): Promise<T> {
  if (!response.ok) {
    const bodyText = await readBodyText(response);
    const retryable = response.status === 429 || response.status >= 500;
    const detail = bodyText === '' ? '' : `: ${truncate(bodyText, 400)}`;
    throw new HttpError(
      `${method} ${sanitizeUrl(url)} failed with HTTP ${response.status}${detail}`,
      response.status,
      retryable,
    );
  }
  try {
    return (await response.json()) as T;
  } catch {
    throw new HttpError(`${method} ${sanitizeUrl(url)} returned a non-JSON body`, response.status, false);
  }
}

/** Best-effort response body as text (empty string when unreadable). */
async function readBodyText(response: Response): Promise<string> {
  try {
    return await response.text();
  } catch {
    try {
      return JSON.stringify(await response.json());
    } catch {
      return '';
    }
  }
}
