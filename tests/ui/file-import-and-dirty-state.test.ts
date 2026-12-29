import { describe, expect, it } from 'vitest';
import { canStopSession, hasPendingManualValue, providerConfigHasChanges } from '../../src/ui/lib/dirty-state';
import { isLikelyMemoryProfileFile, normalizeMemoryFileName } from '../../src/ui/lib/import-guards';
import type { ProviderConfig } from '../../src/shared/types';

const baseProvider: ProviderConfig = {
  id: 'provider-1',
  type: 'openrouter',
  model: 'openai/gpt-4o-mini',
  apiKey: 'secret-test-key',
};

describe('provider dirty state', () => {
  it('keeps a blank new provider form clean', () => {
    expect(providerConfigHasChanges({
      id: 'provider-new',
      type: 'openai',
      model: '',
    }, null)).toBe(false);
  });

  it('marks new API key and model values as unsaved', () => {
    expect(providerConfigHasChanges({ ...baseProvider, apiKey: 'new-key' }, null)).toBe(true);
    expect(providerConfigHasChanges({ ...baseProvider, model: 'another/model' }, null)).toBe(true);
  });

  it('returns clean after save and dirty again when the API key or model changes', () => {
    expect(providerConfigHasChanges(baseProvider, baseProvider)).toBe(false);
    expect(providerConfigHasChanges({ ...baseProvider, apiKey: 'changed-key' }, baseProvider)).toBe(true);
    expect(providerConfigHasChanges({ ...baseProvider, model: 'another/model' }, baseProvider)).toBe(true);
  });
});

describe('manual Apply dirty state', () => {
  it('enables Apply only for a new non-empty value', () => {
    expect(hasPendingManualValue('', null)).toBe(false);
    expect(hasPendingManualValue('   ', null)).toBe(false);
    expect(hasPendingManualValue(' corrected answer ', null)).toBe(true);
    expect(hasPendingManualValue('corrected answer', 'corrected answer')).toBe(false);
    expect(hasPendingManualValue('new answer', 'corrected answer')).toBe(true);
  });
});

describe('memory Markdown import guards', () => {
  it('recognizes candidate profile files', () => {
    const profile = [
      '# Candidate profile',
      'Full Name: Devansh Gaur',
      'Email: dev@example.com',
      'Phone: 0000000000',
      'University: VIT Bhopal',
      'Technical Skills: Python, C++',
    ].join('\n');
    expect(isLikelyMemoryProfileFile('candidate-profile.md', profile)).toBe(true);
  });

  it('keeps Markdown question/answer files in the answer-key flow', () => {
    const questions = [
      '## What is your preferred programming language?',
      'Python',
      '## What is your preferred work location?',
      'Remote',
    ].join('\n\n');
    expect(isLikelyMemoryProfileFile('application-answers.md', questions)).toBe(false);
  });

  it('normalizes supported Markdown file names and rejects other formats', () => {
    expect(normalizeMemoryFileName('profile.md')).toBe('profile.md');
    expect(normalizeMemoryFileName('candidate.markdown')).toBe('candidate.markdown');
    expect(normalizeMemoryFileName('../profile.txt')).toBeNull();
    expect(normalizeMemoryFileName('')).toBeNull();
  });
});


describe('session Stop availability', () => {
  it('allows stopping during detection, filling, pause and review', () => {
    expect(canStopSession('detecting')).toBe(true);
    expect(canStopSession('running')).toBe(true);
    expect(canStopSession('paused')).toBe(true);
    expect(canStopSession('awaiting_review')).toBe(true);
  });

  it('does not offer Stop after termination or once submission is in flight', () => {
    expect(canStopSession('idle')).toBe(false);
    expect(canStopSession('submitting')).toBe(false);
    expect(canStopSession('done')).toBe(false);
    expect(canStopSession('error')).toBe(false);
  });
});
