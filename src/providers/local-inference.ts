/**
 * Local inference server providers: Ollama's native API plus thin
 * OpenAI-compatible wrappers for LM Studio, llama.cpp and vLLM.
 *
 * Local servers need no API key; when one is configured it is still sent as a
 * Bearer token for gateways that require authentication. LM Studio and vLLM
 * (and llama.cpp builds with embeddings enabled) expose the OpenAI-compatible
 * /v1/embeddings endpoint, so embeddings are declared as supported.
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
import { formatError, parseImageDataUrl, requestJson } from './http';
import { PROVIDER_KIND_LABELS } from './provider-interface';
import { OpenAICompatibleProvider } from './openai-compatible';

const OLLAMA_BASE_URL = 'http://localhost:11434';
const LMSTUDIO_BASE_URL = 'http://localhost:1234/v1';
const LLAMACPP_BASE_URL = 'http://localhost:8080/v1';
const VLLM_BASE_URL = 'http://localhost:8000/v1';

/** Local models are vision-capable when their name says so (llava, *-vl, vision). */
const LOCAL_VISION_PATTERN = /vision|llava|vl/i;

/** Ollama vision heuristic per the native model families. */
const OLLAMA_VISION_PATTERN = /llava|llama3\.2-vision|vision/i;

interface OllamaChatResponse {
  model?: string;
  message?: { role?: string; content?: string };
  prompt_eval_count?: number;
  eval_count?: number;
}

interface OllamaEmbedResponse {
  embedding?: number[];
}

/** Provider for a local Ollama server using its native /api endpoints. */
export class OllamaProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;

  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig) {
    if (!config.model) {
      throw new Error(`Provider "${config.id}" (${config.type}) is missing a model`);
    }
    this.id = config.id;
    this.name = config.label || PROVIDER_KIND_LABELS.ollama;
    this.config = config;
    this.baseUrl = (config.baseUrl ?? OLLAMA_BASE_URL).trim().replace(/\/+$/, '');
  }

  get capabilities(): ProviderCapabilities {
    return {
      text: true,
      vision: OLLAMA_VISION_PATTERN.test(this.config.model),
      embeddings: true,
      structuredOutput: true,
    };
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const body: Record<string, unknown> = {
      model: this.config.model,
      messages: request.messages.map((message) => this.toOllamaMessage(message)),
      stream: false,
    };
    const options: Record<string, unknown> = {};
    if (request.temperature !== undefined) options.temperature = request.temperature;
    if (request.maxTokens !== undefined) options.num_predict = request.maxTokens;
    if (Object.keys(options).length > 0) body.options = options;
    if (request.json) body.format = 'json';

    const data = await requestJson<OllamaChatResponse>(
      `${this.baseUrl}/api/chat`,
      { method: 'POST', body },
      this.requestOptions(),
    );
    return {
      text: data.message?.content ?? '',
      model: data.model ?? this.config.model,
      usage:
        data.prompt_eval_count !== undefined || data.eval_count !== undefined
          ? { promptTokens: data.prompt_eval_count, completionTokens: data.eval_count }
          : undefined,
    };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const model = this.config.embeddingModel || this.config.model;
    const vectors: number[][] = [];
    for (const prompt of texts) {
      const data = await requestJson<OllamaEmbedResponse>(
        `${this.baseUrl}/api/embeddings`,
        { method: 'POST', body: { model, prompt } },
        this.requestOptions(),
      );
      vectors.push(data.embedding ?? []);
    }
    return vectors;
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      await requestJson(`${this.baseUrl}/api/tags`, { method: 'GET' }, this.requestOptions());
      return { ok: true, message: `Connected to ${this.name} at ${this.baseUrl}: local model list retrieved` };
    } catch (error) {
      return { ok: false, message: `Failed to connect to ${this.name} at ${this.baseUrl}: ${formatError(error)}` };
    }
  }

  private requestOptions(): RequestOptions {
    return { timeoutMs: this.config.timeoutMs, maxRetries: this.config.maxRetries };
  }

  private toOllamaMessage(message: ChatMessage): Record<string, unknown> {
    if (message.role === 'user' && message.images && message.images.length > 0) {
      return {
        role: message.role,
        content: message.content,
        images: message.images.map((image) => parseImageDataUrl(image).data),
      };
    }
    return { role: message.role, content: message.content };
  }
}

/** Create a provider for a local Ollama server. */
export function createOllamaProvider(config: ProviderConfig): LLMProvider {
  return new OllamaProvider(config);
}

/** Create a provider for LM Studio's OpenAI-compatible server. */
export function createLMStudioProvider(config: ProviderConfig): LLMProvider {
  return new OpenAICompatibleProvider(
    config,
    { baseUrl: LMSTUDIO_BASE_URL, name: PROVIDER_KIND_LABELS.lmstudio },
    { visionPattern: LOCAL_VISION_PATTERN },
  );
}

/** Create a provider for llama.cpp's OpenAI-compatible server. */
export function createLlamaCppProvider(config: ProviderConfig): LLMProvider {
  return new OpenAICompatibleProvider(
    config,
    { baseUrl: LLAMACPP_BASE_URL, name: PROVIDER_KIND_LABELS.llamacpp },
    { visionPattern: LOCAL_VISION_PATTERN },
  );
}

/** Create a provider for vLLM's OpenAI-compatible server. */
export function createVLLMProvider(config: ProviderConfig): LLMProvider {
  return new OpenAICompatibleProvider(
    config,
    { baseUrl: VLLM_BASE_URL, name: PROVIDER_KIND_LABELS.vllm },
    { visionPattern: LOCAL_VISION_PATTERN },
  );
}
