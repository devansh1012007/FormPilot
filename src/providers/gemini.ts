/**
 * Google Gemini provider over the Generative Language API (v1beta REST).
 *
 * Authentication uses the x-goog-api-key header; a key embedded in the
 * configured baseUrl as ?key=... is also accepted and normalized into the
 * header so it never leaks into logged URLs. Images are sent as inline_data
 * parts, JSON output via generationConfig.responseMimeType.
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

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta';

interface GeminiPart {
  text?: string;
  inline_data?: { mime_type: string; data: string };
}

interface GeminiContent {
  role: 'user' | 'model';
  parts: GeminiPart[];
}

interface GeminiGenerationConfig {
  temperature?: number;
  maxOutputTokens?: number;
  responseMimeType?: string;
}

interface GeminiGenerateRequest {
  systemInstruction?: { parts: [{ text: string }] };
  contents: GeminiContent[];
  generationConfig: GeminiGenerationConfig;
}

interface GeminiGenerateResponse {
  candidates?: { content?: { parts?: { text?: string }[] } }[];
  modelVersion?: string;
  usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number };
}

interface GeminiEmbedResponse {
  embedding?: { values?: number[] };
}

/** Gemini provider over the Generative Language REST API. */
export class GeminiProvider implements LLMProvider {
  readonly id: string;
  readonly name: string;

  private readonly config: ProviderConfig;
  private readonly baseUrl: string;
  private readonly apiKey: string | undefined;

  constructor(config: ProviderConfig) {
    if (!config.model) {
      throw new Error(`Provider "${config.id}" (${config.type}) is missing a model`);
    }
    const rawBase = (config.baseUrl ?? GEMINI_BASE_URL).trim();
    const keyInUrl = /[?&]key=([^&]+)/.exec(rawBase)?.[1];
    this.baseUrl = rawBase.replace(/[?&]key=[^&]*/gi, '').replace(/\/+$/, '');
    this.apiKey = config.apiKey?.trim() || keyInUrl;
    this.id = config.id;
    this.name = config.label || PROVIDER_KIND_LABELS.gemini;
    this.config = config;
  }

  get capabilities(): ProviderCapabilities {
    return { text: true, vision: true, embeddings: true, structuredOutput: true };
  }

  async chat(request: ChatRequest): Promise<ChatResult> {
    const systemText = request.messages
      .filter((message) => message.role === 'system')
      .map((message) => message.content)
      .join('\n\n');
    const contents: GeminiContent[] = request.messages
      .filter((message) => message.role !== 'system')
      .map((message) => ({
        role: message.role === 'assistant' ? ('model' as const) : ('user' as const),
        parts: this.toParts(message),
      }));

    const generationConfig: GeminiGenerationConfig = {};
    if (request.temperature !== undefined) generationConfig.temperature = request.temperature;
    if (request.maxTokens !== undefined) generationConfig.maxOutputTokens = request.maxTokens;
    if (request.json) generationConfig.responseMimeType = 'application/json';

    const body: GeminiGenerateRequest = { contents, generationConfig };
    if (systemText !== '') body.systemInstruction = { parts: [{ text: systemText }] };

    const data = await requestJson<GeminiGenerateResponse>(
      `${this.baseUrl}/models/${encodeURIComponent(this.config.model)}:generateContent`,
      { method: 'POST', body },
      this.requestOptions(),
    );
    return {
      text: (data.candidates?.[0]?.content?.parts ?? []).map((part) => part.text ?? '').join(''),
      model: data.modelVersion ?? this.config.model,
      usage: data.usageMetadata
        ? {
            promptTokens: data.usageMetadata.promptTokenCount,
            completionTokens: data.usageMetadata.candidatesTokenCount,
          }
        : undefined,
    };
  }

  async embed(texts: string[]): Promise<number[][]> {
    if (texts.length === 0) return [];
    const model = this.config.embeddingModel || 'text-embedding-004';
    const vectors: number[][] = [];
    for (const text of texts) {
      const data = await requestJson<GeminiEmbedResponse>(
        `${this.baseUrl}/models/${encodeURIComponent(model)}:embedContent`,
        { method: 'POST', body: { content: { parts: [{ text }] } } },
        this.requestOptions(),
      );
      vectors.push(data.embedding?.values ?? []);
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

  private requestOptions(): RequestOptions {
    const headers: Record<string, string> = this.apiKey ? { 'x-goog-api-key': this.apiKey } : {};
    return { headers, timeoutMs: this.config.timeoutMs, maxRetries: this.config.maxRetries };
  }

  private toParts(message: ChatMessage): GeminiPart[] {
    const parts: GeminiPart[] = [{ text: message.content }];
    if (message.images) {
      for (const image of message.images) {
        const { mimeType, data } = parseImageDataUrl(image);
        parts.push({ inline_data: { mime_type: mimeType, data } });
      }
    }
    return parts;
  }
}

/** Create a Gemini provider from a stored configuration. */
export function createGeminiProvider(config: ProviderConfig): LLMProvider {
  return new GeminiProvider(config);
}
