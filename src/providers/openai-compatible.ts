/**
 * OpenAI-compatible chat provider.
 *
 * Talks to any endpoint implementing the OpenAI REST surface: OpenAI itself,
 * LM Studio, llama.cpp, vLLM, OpenRouter or self-hosted gateways. API keys are
 * optional so plain local servers work without authentication. Never touches
 * the DOM; designed to run inside the background service worker.
 */
import type {
  ChatMessage,
  ChatRequest,
  ChatResult,
  LLMProvider,
  ProviderCapabilities,
  ProviderConfig,
} from '../shared/types';
import type { RequestOptions } from './http';
import { formatError, requestJson, toDataUrl } from './http';

/** Fallbacks a factory can pass so callers need not repeat well-known endpoints. */
export interface OpenAICompatibleDefaults {
  baseUrl: string;
  name: string;
}

/** Optional capability tweaks for wrapper factories (e.g. local servers). */
export interface OpenAICompatibleOptions {
  /** Model-name pattern marking served models as vision-capable. */
  visionPattern?: RegExp;
}

/**
 * Default vision heuristic: the OpenAI vision families plus the model names
 * commonly routed through OpenAI-compatible gateways.
 */
const DEFAULT_VISION_PATTERN = /gpt-4o|gpt-4\.1|vision|claude-3|gemini/i;

interface OpenAIContentPartText {
  type: 'text';
  text: string;
}

interface OpenAIContentPartImage {
  type: 'image_url';
  image_url: { url: string };
}

type OpenAIContentPart = OpenAIContentPartText | OpenAIContentPartImage;

interface OpenAIChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string | OpenAIContentPart[];
}

interface OpenAIChatCompletionResponse {
  choices?: { message?: { role?: string; content?: string } }[];
  model?: string;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

interface OpenAIEmbeddingsResponse {
  data?: { index?: number; embedding?: number[] }[];
}

/** Provider for any OpenAI-compatible /chat/completions + /embeddings endpoint. */
export class OpenAICompatibleProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;

  private readonly config: ProviderConfig;
  private readonly baseUrl: string;
  private readonly visionPattern: RegExp;

  constructor(config: ProviderConfig, defaults?: OpenAICompatibleDefaults, options?: OpenAICompatibleOptions) {
    if (!config.model) {
      throw new Error(`Provider "${config.id}" (${config.type}) is missing a model`);
    }
    const baseUrl = (config.baseUrl ?? defaults?.baseUrl ?? '').trim().replace(/\/+$/, '');
    if (!baseUrl) {
      throw new Error(`Provider "${config.id}" (${config.type}) requires a baseUrl`);
    }
    this.id = config.id;
    this.name = config.label || defaults?.name || 'OpenAI-compatible';
    this.config = config;
    this.baseUrl = baseUrl;
    this.visionPattern = options?.visionPattern ?? DEFAULT_VISION_PATTERN;
  }

  get capabilities(): ProviderCapabilities {
    return {
      text: true,
      vision: this.visionPattern.test(this.config.model),
      embeddings: true,
      structuredOutput: true,
    };
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages.map((message) => this.toApiMessage(message)),
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (request.maxTokens !== undefined) body.max_tokens = request.maxTokens;
    if (request.json) body.response_format = { type: 'json_object' };

    const data = await requestJson<OpenAIChatCompletionResponse>(
      `${this.baseUrl}/chat/completions`,
      { method: 'POST', body },
      this.requestOptions(),
    );
    return {
      text: data.choices?.[0]?.message?.content ?? '',
      model: data.model ?? this.config.model,
      usage: data.usage
        ? { promptTokens: data.usage.prompt_tokens, completionTokens: data.usage.completion_tokens }
        : undefined,
    };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const model = this.config.embeddingModel || 'text-embedding-3-small';
    const data = await requestJson<OpenAIEmbeddingsResponse>(
      `${this.baseUrl}/embeddings`,
      { method: 'POST', body: { model, input: texts } },
      this.requestOptions(),
    );
    const entries = [...(data.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    const vectors = entries.map((entry) => entry.embedding ?? []);
    if (vectors.length !== texts.length) {
      throw new Error(`${this.name} returned ${vectors.length} embeddings for ${texts.length} inputs`);
    }
    return vectors;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      await requestJson(`${this.baseUrl}/models`, { method: 'GET' }, this.requestOptions());
      return { ok: true, message: `Connected to ${this.name}: model list retrieved from ${this.baseUrl}` };
    } catch (error) {
      return { ok: false, message: `Failed to connect to ${this.name}: ${formatError(error)}` };
    }
  }

  /** Merge the configured Bearer auth (if any) with timeout / retry settings. */
  protected requestOptions(): RequestOptions {
    const apiKey = this.config.apiKey?.trim();
    const headers: Record<string, string> = apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
    return { headers, timeoutMs: this.config.timeoutMs, maxRetries: this.config.maxRetries };
  }

  /** Map a normalized chat message to the OpenAI wire format. */
  private toApiMessage(message: ChatMessage): OpenAIChatMessage {
    if (message.role === 'user' && message.images && message.images.length > 0) {
      const parts: OpenAIContentPart[] = [{ type: 'text', text: message.content }];
      for (const image of message.images) {
        parts.push({ type: 'image_url', image_url: { url: toDataUrl(image) } });
      }
      return { role: message.role, content: parts };
    }
    return { role: message.role, content: message.content };
  }
}
