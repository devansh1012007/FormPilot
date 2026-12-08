/**
 * Tests for the OpenAI-compatible provider: request shape, auth handling,
 * retry policy, timeout behavior, embeddings and capability heuristics.
 * Also covers the official OpenAI factory and the local server factories.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../../src/shared/types';
import { OpenAICompatibleProvider } from '../../src/providers/openai-compatible';
import { createOpenAIProvider } from '../../src/providers/openai';
import { createLMStudioProvider, createVLLMProvider } from '../../src/providers/local-inference';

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

const baseConfig: ProviderConfig = {
  id: 'openai-test',
  type: 'openai-compatible',
  baseUrl: 'http://localhost:9999/v1',
  apiKey: 'sk-test-key-123',
  model: 'gpt-4o-mini',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('OpenAICompatibleProvider.chat', () => {
  it('posts to {base}/chat/completions with the Authorization header', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({
        choices: [{ message: { role: 'assistant', content: 'hello world' } }],
        model: 'gpt-4o-mini-2024',
        usage: { prompt_tokens: 5, completion_tokens: 7 },
      }),
    );

    const provider = new OpenAICompatibleProvider(baseConfig);
    const result = await provider.chat({
      messages: [{ role: 'user', content: 'hi' }],
      temperature: 0.2,
      maxTokens: 128,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('http://localhost:9999/v1/chat/completions');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk-test-key-123');
    expect(headers['content-type']).toBe('application/json');

    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown>;
    expect(body.model).toBe('gpt-4o-mini');
    expect(body.messages).toEqual([{ role: 'user', content: 'hi' }]);
    expect(body.temperature).toBe(0.2);
    expect(body.max_tokens).toBe(128);
    expect(body.response_format).toBeUndefined();

    expect(result).toEqual({
      text: 'hello world',
      model: 'gpt-4o-mini-2024',
      usage: { promptTokens: 5, completionTokens: 7 },
    });
  });

  it('sets response_format json_object when json is requested', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: '{"ok":true}' } }], model: 'gpt-4o-mini' }),
    );

    const provider = new OpenAICompatibleProvider(baseConfig);
    const result = await provider.chat({ messages: [{ role: 'user', content: 'give json' }], json: true });

    const body = JSON.parse(String(calls[0].init.body)) as { response_format?: { type?: string } };
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(result.text).toBe('{"ok":true}');
  });

  it('omits the Authorization header for local servers without an API key', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: 'local' } }], model: 'local-model' }),
    );

    const provider = new OpenAICompatibleProvider({
      ...baseConfig,
      apiKey: undefined,
      baseUrl: 'http://localhost:1234/v1/',
    });
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(calls[0].url).toBe('http://localhost:1234/v1/chat/completions');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers.Authorization).toBeUndefined();
  });

  it('uses OpenAI content parts for user messages carrying images', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: 'a cat' } }], model: 'gpt-4o' }),
    );

    const provider = new OpenAICompatibleProvider(baseConfig);
    await provider.chat({ messages: [{ role: 'user', content: 'what is this?', images: ['aGVsbG8='] }] });

    const body = JSON.parse(String(calls[0].init.body)) as { messages: { role: string; content: unknown }[] };
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'what is this?' },
      { type: 'image_url', image_url: { url: 'data:image/png;base64,aGVsbG8=' } },
    ]);
  });

  it('retries a 500 response and succeeds on the second attempt', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount += 1;
        return callCount === 1
          ? mockResponse({ error: 'internal' }, 500)
          : mockResponse({ choices: [{ message: { content: 'recovered' } }], model: 'gpt-4o-mini' });
      }),
    );

    const provider = new OpenAICompatibleProvider({ ...baseConfig, maxRetries: 2 });
    const result = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(callCount).toBe(2);
    expect(result.text).toBe('recovered');
  });

  it('retries a 429 response', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount += 1;
        return callCount === 1
          ? mockResponse({ error: 'rate limited' }, 429)
          : mockResponse({ choices: [{ message: { content: 'ok' } }], model: 'm' });
      }),
    );

    const provider = new OpenAICompatibleProvider({ ...baseConfig, maxRetries: 2 });
    const result = await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(callCount).toBe(2);
    expect(result.text).toBe('ok');
  });

  it('does not retry a 400 response', async () => {
    let callCount = 0;
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        callCount += 1;
        return mockResponse({ error: { message: 'bad request' } }, 400);
      }),
    );

    const provider = new OpenAICompatibleProvider({ ...baseConfig, maxRetries: 2 });
    await expect(provider.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(/HTTP 400/);
    expect(callCount).toBe(1);
  });

  it('rejects through the AbortController path when fetch never resolves', async () => {
    let capturedSignal: AbortSignal | undefined;
    vi.stubGlobal(
      'fetch',
      vi.fn((_url: unknown, init?: unknown) => {
        capturedSignal = ((init ?? {}) as { signal?: AbortSignal }).signal;
        return new Promise<unknown>(() => undefined); // never settles
      }),
    );

    const provider = new OpenAICompatibleProvider({ ...baseConfig, timeoutMs: 40, maxRetries: 0 });
    await expect(provider.chat({ messages: [{ role: 'user', content: 'hi' }] })).rejects.toThrow(
      /timed out after 40ms/,
    );
    expect(capturedSignal?.aborted).toBe(true);
  });
});

describe('OpenAICompatibleProvider.embed', () => {
  it('posts to {base}/embeddings and maps vectors in input order', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({
        data: [
          { index: 1, object: 'embedding', embedding: [0.3, 0.4] },
          { index: 0, object: 'embedding', embedding: [0.1, 0.2] },
        ],
      }),
    );

    const provider = new OpenAICompatibleProvider(baseConfig);
    const vectors = await provider.embed(['first', 'second']);

    expect(calls[0].url).toBe('http://localhost:9999/v1/embeddings');
    const body = JSON.parse(String(calls[0].init.body)) as { model: string; input: string[] };
    expect(body.model).toBe('text-embedding-3-small');
    expect(body.input).toEqual(['first', 'second']);
    expect(vectors).toEqual([
      [0.1, 0.2],
      [0.3, 0.4],
    ]);
  });

  it('honors the configured embedding model', async () => {
    const calls = stubFetchWithRecording(() => mockResponse({ data: [{ index: 0, embedding: [1] }] }));

    const provider = new OpenAICompatibleProvider({ ...baseConfig, embeddingModel: 'text-embedding-3-large' });
    await provider.embed(['only']);

    const body = JSON.parse(String(calls[0].init.body)) as { model: string };
    expect(body.model).toBe('text-embedding-3-large');
  });
});

describe('OpenAICompatibleProvider.testConnection and capabilities', () => {
  it('GETs {base}/models and reports ok on a 200', async () => {
    const calls = stubFetchWithRecording(() => mockResponse({ data: [] }));

    const provider = new OpenAICompatibleProvider(baseConfig);
    const result = await provider.testConnection();

    expect(calls[0].url).toBe('http://localhost:9999/v1/models');
    expect(calls[0].init.method).toBe('GET');
    expect(result.ok).toBe(true);
    expect(result.message).toContain('Connected');
  });

  it('derives vision capability from the model name', () => {
    const vision = new OpenAICompatibleProvider({ ...baseConfig, model: 'gpt-4o' });
    expect(vision.capabilities).toEqual({ text: true, vision: true, embeddings: true, structuredOutput: true });
    const textOnly = new OpenAICompatibleProvider({ ...baseConfig, model: 'gpt-3.5-turbo' });
    expect(textOnly.capabilities.vision).toBe(false);
  });

  it('throws descriptive errors for invalid configs', () => {
    expect(() => new OpenAICompatibleProvider({ ...baseConfig, baseUrl: undefined })).toThrow(/baseUrl/);
    expect(() => new OpenAICompatibleProvider({ ...baseConfig, model: '' })).toThrow(/missing a model/);
  });
});

describe('createOpenAIProvider', () => {
  it('binds to the official OpenAI endpoint', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: 'hi' } }], model: 'gpt-4o-mini' }),
    );

    const provider = createOpenAIProvider({ id: 'oa', type: 'openai', apiKey: 'sk-official', model: 'gpt-4o-mini' });
    await provider.chat({ messages: [{ role: 'user', content: 'hello' }] });

    expect(calls[0].url).toBe('https://api.openai.com/v1/chat/completions');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBe('Bearer sk-official');
  });
});

describe('local OpenAI-compatible factories', () => {
  it('defaults LM Studio to localhost:1234/v1 without an API key', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: 'x' } }], model: 'llava-7b' }),
    );

    const provider = createLMStudioProvider({ id: 'lm', type: 'lmstudio', model: 'llava-7b' });
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(calls[0].url).toBe('http://localhost:1234/v1/chat/completions');
    expect((calls[0].init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(provider.capabilities.vision).toBe(true); // llava matches the local vision heuristic
  });

  it('defaults vLLM to localhost:8000/v1', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ choices: [{ message: { content: 'x' } }], model: 'mixtral' }),
    );

    const provider = createVLLMProvider({ id: 'v', type: 'vllm', model: 'mixtral-8x7b-instruct' });
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    expect(calls[0].url).toBe('http://localhost:8000/v1/chat/completions');
    expect(provider.capabilities.vision).toBe(false);
  });
});
