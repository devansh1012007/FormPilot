/**
 * Smoke test: the full panel App mounts in plain jsdom (no chrome) and
 * renders every section of the spec. Verifies that all components, hooks and
 * the bridge degrade gracefully when the extension runtime is unavailable.
 */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { App } from '../../src/ui/App';

(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

describe('App', () => {
  it('renders the full control surface without crashing', async () => {
    const container = document.createElement('div');
    document.body.appendChild(container);
    let root: Root | undefined;

    try {
      await act(async () => {
        root = createRoot(container);
        root.render(<App />);
      });

      const text = container.textContent ?? '';
      expect(text).toContain('FormPilot');
      expect(text).toContain('Form detection');
      expect(text).toContain('Execution mode');
      expect(text).toContain('Answer sources');
      expect(text).toContain('Memory files');
      expect(text).toContain('Job applications');
      expect(text).toContain('Start job application filling');
      expect(text).toContain('Import resumes');
      expect(text).toContain('Notifications');
      expect(text).toContain('AI provider');
      expect(text).toContain('Prompt');
      expect(text).toContain('Navigation');
      expect(text).toContain('Submission');
      expect(text).toContain('Controls');
      expect(text).toContain('Questions');
      expect(text).toContain('no session');
    } finally {
      await act(async () => {
        root?.unmount();
      });
      container.remove();
    }
  });
});
