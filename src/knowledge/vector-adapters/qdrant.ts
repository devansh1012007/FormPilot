/**
 * REST client for a Qdrant vector database server.
 *
 * Embeds texts with its constructor-injected embedder and talks to the Qdrant
 * points HTTP API. All failures (network errors and non-2xx responses) throw
 * descriptive `Error`s so the retrieval engine can catch them and fall back
 * to its local search strategies.
 */
import type { VectorAdapter, VectorAdapterChunk, VectorAdapterMatch } from './types';

/** Shape of the Qdrant `/points/search` response consumed by this adapter. */
interface QdrantSearchResponse {
  result?: {
    id?: string | number;
    score?: number;
    payload?: Record<string, unknown> | null;
  }[];
}

export class QdrantVectorAdapter implements VectorAdapter {
  readonly id = 'qdrant';

  constructor(
    private readonly baseUrl: string,
    private readonly collection: string,
    private readonly embedder: (texts: string[]) => Promise<number[][]>,
  ) {}

  /** Embed and upsert chunks as `{ id, vector, payload }` points. */
  async upsert(chunks: VectorAdapterChunk[]): Promise<void> {
    if (chunks.length === 0) return;
    try {
      const embeddings = await this.embedder(chunks.map((chunk) => chunk.text));
      const points = chunks.map((chunk, index) => ({
        id: chunk.id,
        vector: embeddings[index],
        payload: {
          ...(chunk.metadata ?? {}),
          source: (chunk.metadata?.source as string | undefined) ?? chunk.id,
          text: chunk.text,
        },
      }));
      const response = await fetch(`${this.baseUrl}/collections/${this.collection}/points`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ points }),
      });
      if (!response.ok) {
        throw new Error(`Qdrant upsert failed: HTTP ${response.status} ${response.statusText}`);
      }
    } catch (error) {
      throw new Error(`Qdrant upsert failed: ${errorMessage(error)}`);
    }
  }

  /** Search nearest points and map matches to `{ id, text, score, source }`. */
  async search(queryEmbedding: number[], k: number): Promise<VectorAdapterMatch[]> {
    try {
      const response = await fetch(
        `${this.baseUrl}/collections/${this.collection}/points/search`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ vector: queryEmbedding, limit: k, with_payload: true }),
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      const body = (await response.json()) as QdrantSearchResponse;
      return (body.result ?? []).map((point) => ({
        id: String(point.id ?? ''),
        text: typeof point.payload?.text === 'string' ? point.payload.text : '',
        score: typeof point.score === 'number' ? point.score : 0,
        source: typeof point.payload?.source === 'string' ? point.payload.source : undefined,
      }));
    } catch (error) {
      throw new Error(`Qdrant search failed: ${errorMessage(error)}`);
    }
  }
}

/** Human-readable message for an unknown error value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
