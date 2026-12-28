/**
 * Provider configuration registry: persistence (KeyValueStore, keys prefixed
 * with "providers/"), a type-based provider factory and safe connection
 * testing. Error messages are always redacted and never contain API keys.
 */
import type { KeyValueStore, LLMProvider, ProviderCapabilities, ProviderConfig } from '../shared/types';
import { formatError } from './http';
import { createAnthropicProvider } from './anthropic';
import { createGeminiProvider } from './gemini';
import { createLMStudioProvider, createLlamaCppProvider, createOllamaProvider, createVLLMProvider } from './local-inference';
import { OpenAICompatibleProvider } from './openai-compatible';
import { createOpenAIProvider } from './openai';
import { createOpenRouterProvider } from './openrouter';

/** Storage key prefix under which provider configs are persisted. */
const STORAGE_PREFIX = 'providers/';

/** Result of testing a provider configuration against its live endpoint. */
export interface ProviderTestResult {
  ok: boolean;
  message: string;
  capabilities?: ProviderCapabilities;
}

/** Registry of saved provider configurations and their provider factories. */
export class ProviderRegistry {
  constructor(private readonly store: KeyValueStore) {}

  /** Persist a provider configuration under "providers/{id}". */
  async saveConfig(config: ProviderConfig): Promise<void> {
    await this.store.set(`${STORAGE_PREFIX}${config.id}`, config);
  }

  /** Load a saved provider configuration, or undefined when unknown. */
  async getConfig(id: string): Promise<ProviderConfig | undefined> {
    return this.store.get<ProviderConfig>(`${STORAGE_PREFIX}${id}`);
  }

  /** List all saved provider configurations, sorted by id. */
  async listConfigs(): Promise<ProviderConfig[]> {
    const keys = await this.store.keys(STORAGE_PREFIX);
    const configs: ProviderConfig[] = [];
    for (const key of keys) {
      const config = await this.store.get<ProviderConfig>(key);
      if (config) configs.push(config);
    }
    return configs.sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Remove a saved provider configuration. */
  async deleteConfig(id: string): Promise<void> {
    await this.store.remove(`${STORAGE_PREFIX}${id}`);
  }

  /** Create a provider instance for the given configuration (synchronous, no network). */
  create(config?: ProviderConfig): LLMProvider {
    if (!config) {
      throw new Error('create() requires a provider configuration');
    }
    switch (config.type) {
      case 'openai':
        return createOpenAIProvider(config);
      case 'openrouter':
        return createOpenRouterProvider(config);
      case 'openai-compatible':
        return new OpenAICompatibleProvider(config);
      case 'gemini':
        return createGeminiProvider(config);
      case 'anthropic':
        return createAnthropicProvider(config);
      case 'ollama':
        return createOllamaProvider(config);
      case 'lmstudio':
        return createLMStudioProvider(config);
      case 'llamacpp':
        return createLlamaCppProvider(config);
      case 'vllm':
        return createVLLMProvider(config);
      default:
        throw new Error(`Unknown provider type "${String(config.type)}" for provider "${config.id}"`);
    }
  }

  /**
   * Test a provider configuration against its live endpoint: creates the
   * provider, runs its cheap testConnection call and reports a redacted,
   * human-readable result. Never throws and never leaks the API key.
   */
  async testProvider(config: ProviderConfig): Promise<ProviderTestResult> {
    let provider: LLMProvider;
    try {
      provider = this.create(config);
    } catch (error) {
      return { ok: false, message: formatError(error) };
    }
    try {
      const result = await provider.testConnection();
      return { ...result, capabilities: provider.capabilities };
    } catch (error) {
      return { ok: false, message: formatError(error), capabilities: provider.capabilities };
    }
  }
}
