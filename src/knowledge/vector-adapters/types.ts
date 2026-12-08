/**
 * Contract for pluggable vector stores (local in-memory, Chroma, Qdrant, ...).
 * The retrieval engine delegates search to a remote adapter when one is
 * configured; adapters throw descriptive errors on failure so the engine can
 * fall back to its local strategies.
 */

/** A chunk handed to an adapter for upsert, with its pre-computed embedding. */
export interface VectorAdapterChunk {
  id: string;
  text: string;
  embedding: number[];
  metadata?: Record<string, unknown>;
}

/** A similarity match returned by an adapter search. */
export interface VectorAdapterMatch {
  id: string;
  text: string;
  score: number;
  source?: string;
}

/** Storage backend abstraction used by the retrieval engine. */
export interface VectorAdapter {
  /** Stable identifier of the adapter (e.g. 'local', 'chroma', 'qdrant'). */
  readonly id: string;
  /** Insert or replace chunks by id. Throws a descriptive error on failure. */
  upsert(chunks: VectorAdapterChunk[]): Promise<void>;
  /** Return the `k` nearest chunks to the given query embedding. */
  search(queryEmbedding: number[], k: number): Promise<VectorAdapterMatch[]>;
}
