/**
 * Anthropic Messages API provider.
 *
 * Anthropic has no native JSON response mode, so JSON requests append a
 * system instruction demanding pure JSON and the response text is defensively
 * stripped of Markdown code fences. The API exposes no embeddings endpoint,
 * so the embed method always throws and capabilities.embeddings is false.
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

const ANTHROPIC_BASE_URL = 'https://api.anthropic.com';
const ANTHROPIC_VERSION = '2023-06-01';
const DEFAULT_MAX_TOKENS = 1024;
const JSON_INSTRUCTION =
  'You must respond with a single valid JSON document and nothing else. Never wrap the output in Markdown code fences and never add commentary before or after the JSON.';

interface AnthropicContentBlock {
  type: 'text' | 'image';
  text?: string;
  source?: { type: 'base64'; media_type: string; data: string };
}

interface AnthropicMessagesResponse {
  content?: { type?: string; text?: string }[];
  model?: string;
  usage?: { input_tokens?: number; output_tokens?: number };
}

/** Anthropic Messages API provider. */
export class AnthropicProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;

  private readonly config: ProviderConfig;
  private readonly baseUrl: string;

  constructor(config: ProviderConfig) {
    if (!config.model) {
      throw new Error(`Provider "${config.id}" (${config.type}) is missing a model`);
    }
    this.id = config.id;
    this.name = config.label || PROVIDER_KIND_LABELS.anthropic;
    this.config = config;
    this.baseUrl = (config.baseUrl ?? ANTHROPIC_BASE_URL).trim().replace(/\/+$/, '');
  }

  get capabilities(): ProviderCapabilities {
    return { text: true, vision: true, embeddings: false, structuredOutput: false };
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const systemParts = request.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content);
    if (request.json) systemParts.push(JSON_INSTRUCTION);
    const system = systemParts.join('\n\n');

    const body: Record<string, unknown> = {
      model: this.config.model,
      max_tokens: request.maxTokens ?? DEFAULT_MAX_TOKENS,
      messages: request.messages
        .filter((message) => message.role !== 'system')
        .map((message) => ({
          role: message.role === 'assistant' ? 'assistant' : 'user',
          content: this.toContent(message),
        })),
    };
    if (request.temperature !== undefined) body.temperature = request.temperature;
    if (system !== '') body.system = system;

    const data = await requestJson<AnthropicMessagesResponse>(
      `${this.baseUrl}/v1/messages`,
      { method: 'POST', body },
      this.requestOptions(),
    );
    let text = (data.content ?? [])
      .filter((block) => block.type === 'text')
      .map((block) => block.text ?? '')
      .join('');
    if (request.json) text = stripJsonFences(text);
    return {
      text,
      model: data.model ?? this.config.model,
      usage: data.usage
        ? { promptTokens: data.usage.input_tokens, completionTokens: data.usage.output_tokens }
        : undefined,
    };
  }

  /** Anthropic exposes no embeddings endpoint; always rejects with a clear error. */
  async embed(_texts: string[]): Promise<number[][]> {
    throw new Error(`${this.name} does not support embeddings (capabilities.embeddings is false)`);
  }

  async testConnection(): Promise<{ ok: boolean; message: string }> {
    try {
      await requestJson(
        `${this.baseUrl}/v1/messages`,
        {
          method: 'POST',
          body: {
            model: this.config.model,
            max_tokens: 1,
            messages: [{ role: 'user', content: 'ping' }],
          },
        },
        this.requestOptions(),
      );
      return {
        ok: true,
        message: `Connected to ${this.name}: model ${this.config.model} answered a minimal request`,
      };
    } catch (error) {
      return { ok: false, message: `Failed to connect to ${this.name}: ${formatError(error)}` };
    }
  }

  private requestOptions(): RequestOptions {
    const apiKey = this.config.apiKey?.trim();
    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'anthropic-version': ANTHROPIC_VERSION,
      ...(apiKey ? { 'x-api-key': apiKey } : {}),
    };
    return { headers, timeoutMs: this.config.timeoutMs, maxRetries: this.config.maxRetries };
  }

  private toContent(message: ChatMessage): string | AnthropicContentBlock[] {
    if (message.role === 'user' && message.images && message.images.length > 0) {
      const blocks: AnthropicContentBlock[] = [{ type: 'text', text: message.content }];
      for (const image of message.images) {
        const { mimeType, data } = parseImageDataUrl(image);
        blocks.push({ type: 'image', source: { type: 'base64', media_type: mimeType, data } });
      }
      return blocks;
    }
    return message.content;
  }
}

/** Strip Markdown code fences from a model response. */
function stripJsonFences(text: string): string {
  const trimmed = text.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/.exec(trimmed);
  return fenced ? fenced[1].trim() : trimmed;
}

/** Create an Anthropic provider from a stored configuration. */
export function createAnthropicProvider(config: ProviderConfig): LLMProvider {
  return new AnthropicProvider(config);
}
