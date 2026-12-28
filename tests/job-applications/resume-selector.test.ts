import { describe, expect, it, vi } from 'vitest';
import type { LLMProvider, PageContext, ResumeProfile } from '../../src/shared/types';
import { selectResumeProfile } from '../../src/job-applications/resume-selector';

const context: PageContext = {
  url: 'https://jobs.example.com/backend-engineer/apply',
  hostname: 'jobs.example.com',
  title: 'Senior Backend Engineer',
  description: 'Build APIs and distributed services.',
  visibleText: 'Requirements: Go, PostgreSQL, distributed systems, REST APIs, Docker and production backend services.',
  isJobApplication: true,
};

const profiles: ResumeProfile[] = [
  {
    id: 'backend', name: 'Backend Engineer', targetRole: 'Backend Engineer',
    fileName: 'backend.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,AA==',
    text: 'Go, PostgreSQL, REST APIs, distributed systems, Docker and backend services.',
    createdAt: 1, updatedAt: 1,
  },
  {
    id: 'ai', name: 'AI Engineer', targetRole: 'AI Engineer',
    fileName: 'ai.pdf', mimeType: 'application/pdf', dataUrl: 'data:application/pdf;base64,AA==',
    text: 'PyTorch, model fine-tuning, RAG, embeddings and LLM evaluation.',
    createdAt: 1, updatedAt: 1,
  },
];

describe('selectResumeProfile', () => {
  it('uses local keyword matching to choose the strongest role profile', async () => {
    const selected = await selectResumeProfile(context, profiles);
    expect(selected?.profile.id).toBe('backend');
    expect(selected?.method).toBe('heuristic');
  });

  it('accepts only a profile id that was actually supplied to the model', async () => {
    const provider: LLMProvider = {
      id: 'test', name: 'test',
      capabilities: { text: true, vision: false, embeddings: false, structuredOutput: true },
      chat: vi.fn(async () => ({
        text: JSON.stringify({ profileId: 'ai', confidence: 0.91, rationale: 'The job asks for model serving.' }),
        model: 'test-model',
      })),
      testConnection: async () => ({ ok: true, message: 'ok' }),
    };
    const selected = await selectResumeProfile(context, profiles, provider);
    expect(selected?.profile.id).toBe('ai');
    expect(selected?.method).toBe('model');
    expect(selected?.confidence).toBe(0.91);
  });

  it('falls back locally when the model returns an unknown profile id', async () => {
    const provider: LLMProvider = {
      id: 'test', name: 'test',
      capabilities: { text: true, vision: false, embeddings: false, structuredOutput: true },
      chat: async () => ({ text: '{"profileId":"not-a-real-profile","confidence":1}', model: 'test-model' }),
      testConnection: async () => ({ ok: true, message: 'ok' }),
    };
    const selected = await selectResumeProfile(context, profiles, provider);
    expect(selected?.profile.id).toBe('backend');
    expect(selected?.method).toBe('heuristic');
  });
});
