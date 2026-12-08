/** Small shared utilities used across the extension. */

/** Sleep for the given milliseconds. */
export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Reject with a timeout error if the promise does not settle in time. */
export async function withTimeout<T>(promise: Promise<T>, ms: number, label = 'operation'): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Retry a failing async operation with exponential backoff. */
export async function withRetry<T>(
  fn: () => Promise<T>,
  opts: { retries?: number; delayMs?: number; backoff?: number } = {},
): Promise<T> {
  const { retries = 2, delayMs = 200, backoff = 2 } = opts;
  let lastError: unknown;
  for (let attempt = 0; attempt <= retries; attempt++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (attempt < retries) {
        await sleep(delayMs * Math.pow(backoff, attempt));
      }
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

/** Generate a reasonably unique identifier with an optional prefix. */
export function generateId(prefix?: string): string {
  const rand = Math.random().toString(36).slice(2, 10);
  const time = Date.now().toString(36);
  return prefix ? `${prefix}_${time}${rand}` : `${time}${rand}`;
}

/** Debounce a function. */
export function debounce<A extends unknown[]>(fn: (...args: A) => void, ms: number): (...args: A) => void {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return (...args: A) => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => fn(...args), ms);
  };
}

/**
 * Normalize text for matching: lowercase, collapse whitespace, strip
 * surrounding punctuation and common decoration characters.
 */
export function normalizeText(input: string): string {
  return input
    .toLowerCase()
    .replace(/[\s\u00a0]+/g, ' ')
    .replace(/[.,!?;:()[\]{}"'`*_~|/\\]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Split text into overlapping chunks of roughly `size` characters. */
export function chunkText(text: string, size = 1000, overlap = 150): string[] {
  const clean = text.replace(/\r\n/g, '\n').trim();
  if (!clean) return [];
  if (clean.length <= size) return [clean];
  const chunks: string[] = [];
  let start = 0;
  while (start < clean.length) {
    let end = Math.min(start + size, clean.length);
    if (end < clean.length) {
      const lastBreak = clean.lastIndexOf('\n', end);
      if (lastBreak > start + size / 2) end = lastBreak;
    }
    chunks.push(clean.slice(start, end).trim());
    if (end >= clean.length) break;
    start = Math.max(end - overlap, start + 1);
  }
  return chunks;
}

/** Truncate text to a maximum length with an ellipsis. */
export function truncate(text: string, max: number): string {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

/**
 * Word-level similarity between two strings, 0..1. Combines order-sensitive
 * Levenshtein with order-insensitive overlap so that questions phrased with
 * different word order still score high.
 */
export function similarity(a: string, b: string): number {
  const norm = (s: string) => normalizeText(s).split(' ').filter(Boolean);
  const wordsA = norm(a);
  const wordsB = norm(b);
  if (wordsA.length === 0 && wordsB.length === 0) return 1;
  if (wordsA.length === 0 || wordsB.length === 0) return 0;
  const distance = wordLevenshtein(wordsA, wordsB);
  const levenshteinScore = 1 - distance / Math.max(wordsA.length, wordsB.length);
  const setA = new Set(wordsA);
  const setB = new Set(wordsB);
  let overlap = 0;
  for (const word of setA) if (setB.has(word)) overlap++;
  const jaccard = overlap / new Set([...setA, ...setB]).size;
  return Math.max(levenshteinScore, jaccard);
}

function wordLevenshtein(a: string[], b: string[]): number {
  const prev = new Array<number>(b.length + 1);
  const curr = new Array<number>(b.length + 1);
  for (let j = 0; j <= b.length; j++) prev[j] = j;
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}
