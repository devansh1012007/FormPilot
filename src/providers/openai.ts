/**
 * Factory for the official OpenAI endpoint. A thin binding of
 * OpenAICompatibleProvider to https://api.openai.com/v1; a baseUrl set on the
 * config still wins (e.g. for proxies).
 */
import type { LLMProvider, ProviderConfig } from '../shared/types';
import { PROVIDER_KIND_LABELS } from './provider-interface';
import { OpenAICompatibleProvider } from './openai-compatible';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

/** Create a provider bound to the official OpenAI API endpoint. */
export function createOpenAIProvider(config: ProviderConfig): LLMProvider {
  return new OpenAICompatibleProvider(config, {
    baseUrl: OPENAI_BASE_URL,
    name: PROVIDER_KIND_LABELS.openai,
  });
}
