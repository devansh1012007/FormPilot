import { describe, expect, it } from 'vitest';
import { Logger, redact } from '../../src/shared/logging';

describe('redact', () => {
  it('redacts values of sensitive keys', () => {
    const output = redact({ apiKey: 'sk-secret123', name: 'FormPilot' }) as Record<string, unknown>;
    expect(output.apiKey).toBe('[REDACTED]');
    expect(output.name).toBe('FormPilot');
  });
  it('redacts token-like strings in nested structures', () => {
    const output = redact({
      config: { authorization: 'Bearer abc.def.ghi', note: 'safe text' },
    }) as { config: Record<string, unknown> };
    expect(output.config.authorization).toBe('[REDACTED]');
    expect(output.config.note).toBe('safe text');
  });
  it('redacts GitHub PATs embedded anywhere', () => {
    const output = redact({ url: 'https://x?token=ghp_abc123def456' }) as Record<string, unknown>;
    expect(String(output.url)).not.toContain('ghp_abc123def456');
  });
});

describe('Logger', () => {
  it('writes entries with merged bindings and error details', () => {
    const entries: unknown[] = [];
    const logger = new Logger({ write: (e) => entries.push(e) }, { sessionId: 's1', platform: 'google-forms' });
    logger.child({ adapterId: 'google-forms' }).error('fill failed', { questionId: 'q1' }, new Error('boom'));
    const entry = entries[0] as { sessionId?: string; adapterId?: string; questionId?: string; errorDetails?: string; level?: string };
    expect(entry.sessionId).toBe('s1');
    expect(entry.adapterId).toBe('google-forms');
    expect(entry.questionId).toBe('q1');
    expect(entry.level).toBe('error');
    expect(entry.errorDetails).toContain('boom');
  });
});
