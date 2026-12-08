/**
 * In-memory {@link VectorAdapter} used as the default optional adapter.
 *
 * Keeps chunks in plain arrays and ranks searches by cosine similarity, so
 * sessions work without any external vector database.
 */
import { cosineSimilarity } from '../retrieval-engine';
import type { VectorAdapter, VectorAdapterChunk, VectorAdapterMatch } from './types';

export class LocalVectorAdapter implements VectorAdapter {
  readonly id = 'local';

  private readonly chunks: VectorAdapterChunk[] = [];

  /** Optionally seed the adapter with initial chunks. */
  constructor(initial?: VectorAdapterChunk[]) {
    if (initial) this.chunks.push(...initial);
  }

  /** Insert chunks, replacing any previously stored chunk with the same id. */
  async upsert(chunks: VectorAdapterChunk[]): Promise<void> {
    for (const chunk of chunks) {
      const index = this.chunks.findIndex((existing) => existing.id === chunk.id);
      if (index >= 0) this.chunks[index] = chunk;
      else this.chunks.push(chunk);
    }
  }

  /** Return the `k` chunks whose embedding is most cosine-similar to the query. */
  async search(queryEmbedding: number[], k: number): Promise<VectorAdapterMatch[]> {
    return this.chunks
      .map((chunk) => ({
        id: chunk.id,
        text: chunk.text,
        score: cosineSimilarity(queryEmbedding, chunk.embedding),
        source: typeof chunk.metadata?.source === 'string' ? chunk.metadata.source : undefined,
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, k));
  }
}
