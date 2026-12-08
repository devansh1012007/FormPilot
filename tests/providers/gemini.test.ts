/**
 * Tests for the Gemini provider: request shape, header auth (including the
 * ?key= fallback), JSON mode, vision parts, embeddings and connection testing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../../src/shared/types';
import { createGeminiProvider } from '../../src/providers/gemini';

interface RecordedCall {
  url: string;
  init: Record<string, unknown>;
}

/** Build a minimal Response-like object (avoids depending on the real Response). */
function mockResponse(body: unknown, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  };
}

/** Stub the global fetch and record every call. */
function stubFetchWithRecording(respond: (call: RecordedCall) => unknown): RecordedCall[] {
  const calls: RecordedCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (url: unknown, init?: unknown) => {
      const call: RecordedCall = { url: String(url), init: (init ?? {}) as Record<string, unknown> };
      calls.push(call);
      return respond(call);
    }),
  );
  return calls;
}

const config: ProviderConfig = {
  id: 'gemini-test',
  type: 'gemini',
  apiKey: 'AIzaTestKey123',
  model: 'gemini-1.5-pro',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('GeminiProvider.chat', () => {
  it('posts to :generateContent with the x-goog-api-key header and maps the response', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({
        candidates: [{ content: { parts: [{ text: 'part one ' }, { text: 'part two' }] } }],
        modelVersion: 'models/gemini-1.5-pro',
        usageMetadata: { promptTokenCount: 11, candidatesTokenCount: 7, totalTokenCount: 18 },
      }),
    );

    const provider = createGeminiProvider(config);
    const result = await provider.chat({
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' },
      ],
      temperature: 0.3,
      maxTokens: 64,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('AIzaTestKey123');

    const body = JSON.parse(String(calls[0].init.body)) as {
      systemInstruction?: { parts: { text: string }[] };
      contents: { role: string; parts: unknown[] }[];
      generationConfig: Record<string, unknown>;
    };
    expect(body.systemInstruction).toEqual({ parts: [{ text: 'Be terse.' }] });
    expect(body.contents).toEqual([
      { role: 'user', parts: [{ text: 'hi' }] },
      { role: 'model', parts: [{ text: 'hello' }] },
      { role: 'user', parts: [{ text: 'bye' }] },
    ]);
    expect(body.generationConfig.temperature).toBe(0.3);
    expect(body.generationConfig.maxOutputTokens).toBe(64);
    expect(body.generationConfig.responseMimeType).toBeUndefined();

    expect(result.text).toBe('part one part two');
    expect(result.model).toBe('models/gemini-1.5-pro');
    expect(result.usage).toEqual({ promptTokens: 11, completionTokens: 7 });
  });

  it('sets responseMimeType application/json when json is requested', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ candidates: [{ content: { parts: [{ text: '{"a":1}' }] } }] }),
    );

    const provider = createGeminiProvider(config);
    const result = await provider.chat({ messages: [{ role: 'user', content: 'json please' }], json: true });

    const body = JSON.parse(String(calls[0].init.body)) as { generationConfig: Record<string, unknown> };
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(result.text).toBe('{"a":1}');
  });

  it('accepts the API key via ?key= in the baseUrl', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ candidates: [{ content: { parts: [{ text: 'ok' }] } }] }),
    );

    const provider = createGeminiProvider({
      ...config,
      apiKey: undefined,
      baseUrl: 'https://generativelanguage.googleapis.com/v1beta?key=URLKEY123',
    });
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-goog-api-key']).toBe('URLKEY123');
    expect(calls[0].url).not.toContain('URLKEY123');
    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-pro:generateContent');
  });

  it('passes images as inline_data parts', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ candidates: [{ content: { parts: [{ text: 'a cat' }] } }] }),
    );

    const provider = createGeminiProvider(config);
    await provider.chat({ messages: [{ role: 'user', content: 'describe', images: ['aGVsbG8='] }] });

    const body = JSON.parse(String(calls[0].init.body)) as { contents: { parts: unknown[] }[] };
    expect(body.contents[0].parts).toEqual([
      { text: 'describe' },
      { inline_data: { mime_type: 'image/png', data: 'aGVsbG8=' } },
    ]);
  });
});

describe('GeminiProvider.embed', () => {
  it('loops over texts against :embedContent with the default embedding model', async () => {
    const calls = stubFetchWithRecording(() => mockResponse({ embedding: { values: [calls.length, 2, 3] } }));

    const provider = createGeminiProvider(config);
    expect(provider.embed).toBeDefined();
    const vectors = await provider.embed!(['alpha', 'beta']);

    expect(calls.map((call) => call.url)).toEqual([
      'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent',
      'https://generativelanguage.googleapis.com/v1beta/models/text-embedding-004:embedContent',
    ]);
    const firstBody = JSON.parse(String(calls[0].init.body)) as { content: { parts: { text: string }[] } };
    const secondBody = JSON.parse(String(calls[1].init.body)) as { content: { parts: { text: string }[] } };
    expect(firstBody.content).toEqual({ parts: [{ text: 'alpha' }] });
    expect(secondBody.content).toEqual({ parts: [{ text: 'beta' }] });
    expect(vectors).toEqual([
      [1, 2, 3],
      [2, 2, 3],
    ]);
  });
});

describe('GeminiProvider.testConnection and capabilities', () => {
  it('GETs the model list with the key header', async () => {
    const calls = stubFetchWithRecording(() => mockResponse({ models: [] }));

    const provider = createGeminiProvider(config);
    const result = await provider.testConnection();

    expect(calls[0].url).toBe('https://generativelanguage.googleapis.com/v1beta/models');
    expect(calls[0].init.method).toBe('GET');
    expect((calls[0].init.headers as Record<string, string>)['x-goog-api-key']).toBe('AIzaTestKey123');
    expect(result.ok).toBe(true);
  });

  it('reports a redacted failure message on HTTP errors', async () => {
    stubFetchWithRecording(() => mockResponse({ error: { message: 'API key not valid' } }, 401));

    const provider = createGeminiProvider(config);
    const result = await provider.testConnection();

    expect(result.ok).toBe(false);
    expect(result.message).toContain('HTTP 401');
    expect(result.message).not.toContain('AIzaTestKey123');
  });

  it('declares vision, embeddings and structured output support', () => {
    const provider = createGeminiProvider(config);
    expect(provider.capabilities).toEqual({ text: true, vision: true, embeddings: true, structuredOutput: true });
  });
});
