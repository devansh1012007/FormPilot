/**
 * Public surface of the inference provider layer: the frozen provider
 * contract (types + labels), all cloud and local provider factories, and the
 * configuration registry. Type re-exports use `export type` (isolatedModules).
 */
export type {
  ChatMessage,
  ChatRequest,
  ChatResult,
  LLMProvider,
  ProviderCapabilities,
  ProviderConfig,
  ProviderType,
} from './provider-interface';
export { PROVIDER_KIND_LABELS } from './provider-interface';

export { OpenAICompatibleProvider } from './openai-compatible';
export type { OpenAICompatibleDefaults, OpenAICompatibleOptions } from './openai-compatible';

export { createOpenAIProvider } from './openai';
export { createOpenRouterProvider } from './openrouter';
export { GeminiProvider, createGeminiProvider } from './gemini';
export { AnthropicProvider, createAnthropicProvider } from './anthropic';
export {
  OllamaProvider,
  createLMStudioProvider,
  createLlamaCppProvider,
  createOllamaProvider,
  createVLLMProvider,
} from './local-inference';
export { ProviderRegistry } from './provider-registry';
export type { ProviderTestResult } from './provider-registry';
