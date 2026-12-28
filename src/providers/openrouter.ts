/**
 * First-class OpenRouter provider backed by its OpenAI-compatible chat API.
 */
import type { LLMProvider, ProviderConfig } from '../shared/types';
import { OpenAICompatibleProvider } from './openai-compatible';

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1';

export function createOpenRouterProvider(config: ProviderConfig): LLMProvider {
  return new OpenAICompatibleProvider(
    { ...config, baseUrl: undefined },
    { baseUrl: OPENROUTER_BASE_URL, name: 'OpenRouter' },
  );
}
