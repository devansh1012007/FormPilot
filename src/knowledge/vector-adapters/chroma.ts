/**
 * REST client for a Chroma vector database server.
 *
 * The adapter embeds texts with its constructor-injected embedder and talks
 * to the Chroma v1 HTTP API. All failures (network errors and non-2xx
 * responses) throw descriptive `Error`s so the retrieval engine can catch
 * them and fall back to its local search strategies.
 */
import type { VectorAdapter, VectorAdapterChunk, VectorAdapterMatch } from './types';

/** Shape of the Chroma `/query` response consumed by {@link ChromaVectorAdapter}. */
interface ChromaQueryResponse {
  ids?: (string | number)[][];
  documents?: (string | null)[][];
  metadatas?: (Record<string, unknown> | null)[][];
  distances?: number[][];
}

export class ChromaVectorAdapter implements VectorAdapter {
  readonly id = 'chroma';

  constructor(
    private readonly baseUrl: string,
    private readonly collection: string,
    private readonly embedder: (texts: string[]) => Promise<number[][]>,
  ) {}

  /** Embed and upsert chunks as `{ id, embedding, metadata: { source, text } }` points. */
  async upsert(chunks: VectorAdapterChunk[]): Promise<void> {
    if (chunks.length === 0) return;
    try {
      const embeddings = await this.embedder(chunks.map((chunk) => chunk.text));
      const points = chunks.map((chunk, index) => ({
        id: chunk.id,
        embedding: embeddings[index],
        metadata: {
          ...(chunk.metadata ?? {}),
          source: (chunk.metadata?.source as string | undefined) ?? chunk.id,
          text: chunk.text,
        },
      }));
      const response = await fetch(
        `${this.baseUrl}/api/v1/collections/${this.collection}/upsert`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ points }),
        },
      );
      if (!response.ok) {
        throw new Error(`Chroma upsert failed: HTTP ${response.status} ${response.statusText}`);
      }
    } catch (error) {
      throw new Error(`Chroma upsert failed: ${errorMessage(error)}`);
    }
  }

  /** Query the collection and map matches to `{ id, text, score, source }`. */
  async search(queryEmbedding: number[], k: number): Promise<VectorAdapterMatch[]> {
    try {
      const response = await fetch(
        `${this.baseUrl}/api/v1/collections/${this.collection}/query`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ query_embeddings: [queryEmbedding], n_results: k }),
        },
      );
      if (!response.ok) {
        throw new Error(`HTTP ${response.status} ${response.statusText}`);
      }
      const body = (await response.json()) as ChromaQueryResponse;
      const ids = body.ids?.[0] ?? [];
      const documents = body.documents?.[0] ?? [];
      const metadatas = body.metadatas?.[0] ?? [];
      const distances = body.distances?.[0];
      return ids.map((id, index) => {
        const distance = distances?.[index];
        return {
          id: String(id),
          text: documents[index] ?? '',
          // Chroma reports cosine distances; convert to a 0..1 similarity score.
          score: typeof distance === 'number' ? 1 - distance : 0,
          source: sourceOf(metadatas[index]),
        };
      });
    } catch (error) {
      throw new Error(`Chroma search failed: ${errorMessage(error)}`);
    }
  }
}

/** Extract a string `source` from a Chroma metadata record. */
function sourceOf(metadata: Record<string, unknown> | null | undefined): string | undefined {
  return metadata && typeof metadata.source === 'string' ? metadata.source : undefined;
}

/** Human-readable message for an unknown error value. */
function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
