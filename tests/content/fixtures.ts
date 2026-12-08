/**
 * Shared helpers for the content-layer tests: fixture loading and a
 * browser context bound to the global jsdom document.
 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BrowserContext } from '../../src/shared/types';

/** Absolute path of the generic fixtures directory. */
const FIXTURES_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'generic');

/**
 * Load one of the tests/fixtures/generic/*.html documents into the
 * current jsdom document (head, body and title are replaced).
 *
 * @param name - Fixture file name without extension.
 */
export function loadFixture(name: string): void {
  const html = readFileSync(join(FIXTURES_DIR, `${name}.html`), 'utf8');
  document.documentElement.innerHTML = html;
}

/**
 * Build a browser context for adapter calls against the current document.
 *
 * @returns A browser context for tests.
 */
export function testContext(): BrowserContext {
  return { url: 'http://localhost/form', getDocument: () => document };
}
