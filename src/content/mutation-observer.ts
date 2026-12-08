/**
 * Mutation watching utilities: a debounced MutationObserver wrapper plus
 * promise-based helpers to wait for DOM changes or arbitrary conditions.
 */
import { sleep } from '../shared/utils';

/**
 * Watches a DOM subtree for changes (childList, subtree, attributes) and
 * invokes a debounced callback after a burst of mutations settles.
 */
export class DomWatcher {
  private observer: MutationObserver | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  /**
   * @param callback - Invoked (debounced) after mutation bursts settle.
   * @param debounceMs - Debounce window in milliseconds.
   */
  constructor(
    private readonly callback: () => void,
    private readonly debounceMs = 200,
  ) {}

  /**
   * Start observing a target element or the whole document.
   *
   * @param target - Element (or document) to observe.
   */
  observe(target: HTMLElement | Document): void {
    this.disconnect();
    if (typeof MutationObserver === 'undefined') return;
    this.observer = new MutationObserver(() => this.schedule());
    this.observer.observe(target, { childList: true, subtree: true, attributes: true });
  }

  /**
   * Stop observing and drop any pending debounced callback.
   */
  disconnect(): void {
    if (this.observer) {
      this.observer.disconnect();
      this.observer = null;
    }
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * Schedule the debounced callback.
   */
  private schedule(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.callback();
    }, this.debounceMs);
  }
}

/**
 * Resolve true on the first mutation batch on the target (debounced 100ms),
 * or false when the timeout elapses without changes.
 *
 * @param target - Element or document to watch.
 * @param timeoutMs - Maximum time to wait in milliseconds.
 * @returns True when a mutation was observed, false on timeout.
 */
export async function waitForChange(target: HTMLElement | Document, timeoutMs = 5000): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    if (typeof MutationObserver === 'undefined') {
      resolve(false);
      return;
    }
    let watcher: DomWatcher | null = null;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (result: boolean): void => {
      watcher?.disconnect();
      if (timer) clearTimeout(timer);
      resolve(result);
    };
    watcher = new DomWatcher(() => finish(true), 100);
    watcher.observe(target);
    timer = setTimeout(() => finish(false), timeoutMs);
  });
}

/**
 * Wait until a predicate holds, checking immediately, on a microtask and
 * then on a polling interval.
 *
 * @param predicate - Condition to check; exceptions count as false.
 * @param timeoutMs - Maximum time to wait in milliseconds.
 * @param pollMs - Polling interval in milliseconds.
 * @returns True once the predicate holds, false on timeout.
 */
export async function waitForCondition(
  predicate: () => boolean,
  timeoutMs = 5000,
  pollMs = 50,
): Promise<boolean> {
  const start = Date.now();
  if (safePredicate(predicate)) return true;
  await Promise.resolve();
  if (safePredicate(predicate)) return true;
  while (Date.now() - start < timeoutMs) {
    await sleep(pollMs);
    if (safePredicate(predicate)) return true;
  }
  return false;
}

/**
 * Run a predicate, treating exceptions as false.
 *
 * @param predicate - Condition to check.
 * @returns The predicate result or false on error.
 */
function safePredicate(predicate: () => boolean): boolean {
  try {
    return predicate();
  } catch {
    return false;
  }
}
