/**
 * Tests for the provider registry: configuration persistence roundtrips
 * (FakeKeyValueStore), the type-based factory and connection testing.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { KeyValueStore, ProviderConfig, ProviderType } from '../../src/shared/types';
import { ProviderRegistry } from '../../src/providers/provider-registry';
import { OpenAICompatibleProvider } from '../../src/providers/openai-compatible';
import { GeminiProvider } from '../../src/providers/gemini';
import { AnthropicProvider } from '../../src/providers/anthropic';
import { OllamaProvider } from '../../src/providers/local-inference';

/** In-memory KeyValueStore implementation used for registry tests. */
class FakeKeyValueStore implements KeyValueStore {
  readonly entries = new Map<string, unknown>();

  async get<T>(key: string): Promise<T | undefined> {
    return this.entries.get(key) as T | undefined;
  }

  async set<T>(key: string, value: T): Promise<void> {
    this.entries.set(key, value);
  }

  async remove(key: string): Promise<void> {
    this.entries.delete(key);
  }

  async keys(prefix?: string): Promise<string[]> {
    return [...this.entries.keys()].filter((key) => (prefix === undefined ? true : key.startsWith(prefix)));
  }
}

/** Build a minimal Response-like object (avoids depending on the real Response). */
function mockResponse(body: unknown, status = 200): unknown {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: '',
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ProviderRegistry persistence', () => {
  it('roundtrips configs through providers/ storage keys', async () => {
    const store = new FakeKeyValueStore();
    const registry = new ProviderRegistry(store);
    const first: ProviderConfig = { id: 'alpha', type: 'openai', model: 'gpt-4o-mini', apiKey: 'sk-alpha' };
    const second: ProviderConfig = { id: 'beta', type: 'gemini', model: 'gemini-1.5-pro', apiKey: 'g-beta' };

    await registry.saveConfig(first);
    await registry.saveConfig(second);

    expect(await store.get('providers/alpha')).toEqual(first);
    expect(await registry.getConfig('alpha')).toEqual(first);
    expect(await registry.getConfig('missing')).toBeUndefined();

    const listed = await registry.listConfigs();
    expect(listed.map((entry) => entry.id)).toEqual(['alpha', 'beta']);
  });

  it('deletes configs', async () => {
    const registry = new ProviderRegistry(new FakeKeyValueStore());
    const config: ProviderConfig = { id: 'alpha', type: 'openai', model: 'gpt-4o-mini' };

    await registry.saveConfig(config);
    await registry.deleteConfig('alpha');

    expect(await registry.getConfig('alpha')).toBeUndefined();
    expect(await registry.listConfigs()).toEqual([]);
  });
});

describe('ProviderRegistry.create', () => {
  it('returns the right provider class per type', () => {
    const registry = new ProviderRegistry(new FakeKeyValueStore());

    expect(registry.create({ id: 'a', type: 'openai', model: 'gpt-4o-mini' })).toBeInstanceOf(
      OpenAICompatibleProvider,
    );
    expect(registry.create({ id: 'router', type: 'openrouter', model: 'openai/gpt-4o-mini' })).toBeInstanceOf(
      OpenAICompatibleProvider,
    );
    expect(
      registry.create({ id: 'b', type: 'openai-compatible', baseUrl: 'http://localhost:1234/v1', model: 'm' }),
    ).toBeInstanceOf(OpenAICompatibleProvider);
    expect(registry.create({ id: 'c', type: 'gemini', model: 'gemini-1.5-pro' })).toBeInstanceOf(GeminiProvider);
    expect(registry.create({ id: 'd', type: 'anthropic', model: 'claude-3' })).toBeInstanceOf(AnthropicProvider);
    expect(registry.create({ id: 'e', type: 'ollama', model: 'llama3' })).toBeInstanceOf(OllamaProvider);
    expect(registry.create({ id: 'f', type: 'lmstudio', model: 'qwen' })).toBeInstanceOf(OpenAICompatibleProvider);
    expect(registry.create({ id: 'g', type: 'llamacpp', model: 'llama' })).toBeInstanceOf(OpenAICompatibleProvider);
    expect(registry.create({ id: 'h', type: 'vllm', model: 'mixtral' })).toBeInstanceOf(OpenAICompatibleProvider);
  });

  it('uses the official OpenRouter API base URL without requiring a custom endpoint', async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      expect(String(input)).toBe('https://openrouter.ai/api/v1/models');
      return mockResponse({ data: [] });
    });
    vi.stubGlobal('fetch', fetchMock);

    const registry = new ProviderRegistry(new FakeKeyValueStore());
    const result = await registry.testProvider({
      id: 'router',
      type: 'openrouter',
      apiKey: 'or-test-key',
      model: 'openai/gpt-4o-mini',
    });
    expect(result.ok).toBe(true);
    expect(result.message).toContain('OpenRouter');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('throws for unknown types and missing configuration', () => {
    const registry = new ProviderRegistry(new FakeKeyValueStore());

    expect(() => registry.create({ id: 'bad', type: 'nope' as ProviderType, model: 'x' })).toThrow(
      /unknown provider type/i,
    );
    expect(() => registry.create()).toThrow(/requires a provider configuration/i);
  });

  it('requires a baseUrl for openai-compatible endpoints', () => {
    const registry = new ProviderRegistry(new FakeKeyValueStore());
    expect(() => registry.create({ id: 'nb', type: 'openai-compatible', model: 'm' })).toThrow(/baseUrl/);
  });
});

describe('ProviderRegistry.testProvider', () => {
  it('returns ok with capabilities on a mocked 200', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => mockResponse({ data: [] })));

    const registry = new ProviderRegistry(new FakeKeyValueStore());
    const result = await registry.testProvider({ id: 'a', type: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' });

    expect(result.ok).toBe(true);
    expect(result.message).toContain('Connected');
    expect(result.capabilities?.text).toBe(true);
    expect(result.capabilities?.vision).toBe(true);
    expect(result.message).not.toContain('sk-test');
  });

  it('returns a redacted failure message on HTTP errors', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => mockResponse({ error: { message: 'Incorrect API key provided: sk-abcdef123' } }, 401)),
    );

    const registry = new ProviderRegistry(new FakeKeyValueStore());
    const result = await registry.testProvider({ id: 'a', type: 'openai', apiKey: 'sk-test', model: 'gpt-4o-mini' });

    expect(result.ok).toBe(false);
    expect(result.message).toContain('HTTP 401');
    expect(result.message).not.toContain('sk-abcdef123');
    expect(result.message).not.toContain('sk-test');
  });

  it('reports creation failures as ok=false instead of throwing', async () => {
    const registry = new ProviderRegistry(new FakeKeyValueStore());
    const result = await registry.testProvider({ id: 'bad', type: 'nope' as ProviderType, model: 'x' });

    expect(result.ok).toBe(false);
    expect(result.message).toMatch(/unknown provider type/i);
  });
});
