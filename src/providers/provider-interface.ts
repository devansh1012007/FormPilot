/**
 * The inference provider contract. Provider implementations live in
 * src/providers and wrap cloud APIs (OpenAI, Gemini, Anthropic, custom
 * OpenAI-compatible endpoints) or local inference servers (Ollama, LM Studio,
 * llama.cpp, vLLM).
 *
 * The system must distinguish text-capable from vision-capable models; use
 * the capability flags rather than probing at runtime.
 */
import type { ChatMessage, ChatRequest, ChatResult, LLMProvider, ProviderCapabilities, ProviderConfig, ProviderType } from '../shared/types';

export type { ChatMessage, ChatRequest, ChatResult, LLMProvider, ProviderCapabilities, ProviderConfig, ProviderType };

/** Re-exported so consumers can import everything provider-related from one place. */
export const PROVIDER_KIND_LABELS: Record<ProviderType, string> = {
  openai: 'OpenAI',
  openrouter: 'OpenRouter',
  'openai-compatible': 'OpenAI-compatible endpoint',
  gemini: 'Google Gemini',
  anthropic: 'Anthropic',
  ollama: 'Ollama (local)',
  lmstudio: 'LM Studio (local)',
  llamacpp: 'llama.cpp (local)',
  vllm: 'vLLM (local)',
};
