/**
 * Tests for the Anthropic provider: headers, system prompt handling, JSON
 * fallback behavior (instruction + fence stripping), vision blocks, the
 * unsupported embed method and connection testing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderConfig } from '../../src/shared/types';
import { createAnthropicProvider } from '../../src/providers/anthropic';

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
  id: 'anthropic-test',
  type: 'anthropic',
  apiKey: 'sk-ant-test-key',
  model: 'claude-3-5-sonnet-latest',
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('AnthropicProvider.chat', () => {
  it('posts to /v1/messages with x-api-key and anthropic-version headers', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({
        content: [{ type: 'text', text: 'hello there' }],
        model: 'claude-3-5-sonnet-20240620',
        usage: { input_tokens: 4, output_tokens: 6 },
      }),
    );

    const provider = createAnthropicProvider(config);
    const result = await provider.chat({
      messages: [
        { role: 'system', content: 'You are terse.' },
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'more' },
      ],
      temperature: 0.1,
      maxTokens: 77,
    });

    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    expect(calls[0].init.method).toBe('POST');
    const headers = calls[0].init.headers as Record<string, string>;
    expect(headers['x-api-key']).toBe('sk-ant-test-key');
    expect(headers['anthropic-version']).toBe('2023-06-01');
    expect(headers['content-type']).toBe('application/json');

    const body = JSON.parse(String(calls[0].init.body)) as Record<string, unknown> & {
      messages: { role: string; content: unknown }[];
    };
    expect(body.model).toBe('claude-3-5-sonnet-latest');
    expect(body.system).toBe('You are terse.');
    expect(body.max_tokens).toBe(77);
    expect(body.temperature).toBe(0.1);
    expect(body.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'more' },
    ]);

    expect(result).toEqual({
      text: 'hello there',
      model: 'claude-3-5-sonnet-20240620',
      usage: { promptTokens: 4, completionTokens: 6 },
    });
  });

  it('defaults max_tokens to 1024', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ content: [{ type: 'text', text: 'ok' }], model: 'claude-3' }),
    );

    const provider = createAnthropicProvider(config);
    await provider.chat({ messages: [{ role: 'user', content: 'hi' }] });

    const body = JSON.parse(String(calls[0].init.body)) as { max_tokens: number };
    expect(body.max_tokens).toBe(1024);
  });

  it('appends a pure-JSON system instruction and strips code fences', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ content: [{ type: 'text', text: '```json\n{"answer": 42}\n```' }], model: 'claude-3' }),
    );

    const provider = createAnthropicProvider(config);
    const result = await provider.chat({
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'answer as json' },
      ],
      json: true,
    });

    const body = JSON.parse(String(calls[0].init.body)) as { system: string };
    expect(body.system).toContain('Be terse.');
    expect(body.system).toContain('JSON');
    expect(result.text).toBe('{"answer": 42}');
  });

  it('uses image content blocks for user messages with images', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ content: [{ type: 'text', text: 'a cat' }], model: 'claude-3' }),
    );

    const provider = createAnthropicProvider(config);
    await provider.chat({
      messages: [{ role: 'user', content: 'what is this?', images: ['data:image/jpeg;base64,XYZ', 'aGVsbG8='] }],
    });

    const body = JSON.parse(String(calls[0].init.body)) as { messages: { content: unknown }[] };
    expect(body.messages[0].content).toEqual([
      { type: 'text', text: 'what is this?' },
      { type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: 'XYZ' } },
      { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    ]);
  });
});

describe('AnthropicProvider.embed', () => {
  it('throws a clear unsupported error', async () => {
    const provider = createAnthropicProvider(config);
    await expect(provider.embed?.(['x'])).rejects.toThrow(/does not support embeddings/i);
    expect(provider.capabilities.embeddings).toBe(false);
  });
});

describe('AnthropicProvider.testConnection and capabilities', () => {
  it('sends a minimal 1-token message', async () => {
    const calls = stubFetchWithRecording(() =>
      mockResponse({ content: [{ type: 'text', text: '!' }], model: 'claude-3' }),
    );

    const provider = createAnthropicProvider(config);
    const result = await provider.testConnection();

    expect(calls[0].url).toBe('https://api.anthropic.com/v1/messages');
    const body = JSON.parse(String(calls[0].init.body)) as {
      max_tokens: number;
      messages: { role: string; content: string }[];
    };
    expect(body.max_tokens).toBe(1);
    expect(body.messages).toEqual([{ role: 'user', content: 'ping' }]);
    expect(result.ok).toBe(true);
  });

  it('declares no structured output and no embeddings', () => {
    const provider = createAnthropicProvider(config);
    expect(provider.capabilities).toEqual({ text: true, vision: true, embeddings: false, structuredOutput: false });
  });
});
