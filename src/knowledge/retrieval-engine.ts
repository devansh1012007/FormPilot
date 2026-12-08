/**
 * Retrieval-augmented generation (RAG) engine over the shared key/value store.
 *
 * Chunks are persisted under `rag/<namespace>/<chunkId>` keys as
 * {@link StoredChunk} records. Search uses whichever strategy is configured,
 * in priority order:
 *
 * 1. remote vector adapter (requires an embedder to build the query vector);
 * 2. local cosine ranking over chunk embeddings (requires an embedder);
 * 3. keyword scoring fallback (always available).
 *
 * Strategies degrade gracefully: an adapter or embedder failure falls through
 * to the next strategy rather than throwing.
 */
import type { KeyValueStore, RetrievedChunk } from '../shared/types';
import { chunkText, generateId, normalizeText } from '../shared/utils';
import type { VectorAdapter } from './vector-adapters/types';

/** Namespace used when none is specified. */
const DEFAULT_NAMESPACE = 'global';

/** Prefix of every persisted chunk key. */
const RAG_PREFIX = 'rag/';

/** Stored shape of one indexed chunk. */
export interface StoredChunk {
  source: string;
  text: string;
  embedding?: number[];
}

/** Compute the cosine similarity between two vectors (0 when either is zero). */
export function cosineSimilarity(a: number[], b: number[]): number {
  const shared = Math.min(a.length, b.length);
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < shared; i++) {
    dot += a[i] * b[i];
    normA += a[i] * a[i];
    normB += b[i] * b[i];
  }
  for (let i = shared; i < a.length; i++) normA += a[i] * a[i];
  for (let i = shared; i < b.length; i++) normB += b[i] * b[i];
  if (normA === 0 || normB === 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

/** Key prefix of a namespace's chunks. */
function namespacePrefix(namespace: string): string {
  return `${RAG_PREFIX}${namespace}/`;
}

/** Full storage key of one chunk. */
function chunkKey(namespace: string, chunkId: string): string {
  return `${namespacePrefix(namespace)}${chunkId}`;
}

export class RetrievalEngine {
  private embedder: ((texts: string[]) => Promise<number[][]>) | undefined;
  private adapter: VectorAdapter | undefined;

  constructor(private readonly store: KeyValueStore) {}

  /** Provide (or clear with `undefined`) the embedding function used for search. */
  setEmbedder(fn: ((texts: string[]) => Promise<number[][]>) | undefined): void {
    this.embedder = fn;
  }

  /** Provide (or clear with `undefined`) the remote vector store to delegate to. */
  setRemoteAdapter(adapter: VectorAdapter | undefined): void {
    this.adapter = adapter;
  }

  /**
   * Index documents into a namespace: each input text is split with
   * `chunkText` (default 1000/150), every piece gets a generated id and is
   * stored with its source attribution.
   */
  async indexChunks(
    chunks: { source: string; text: string }[],
    namespace: string = DEFAULT_NAMESPACE,
  ): Promise<void> {
    for (const chunk of chunks) {
      for (const piece of chunkText(chunk.text)) {
        await this.store.set<StoredChunk>(chunkKey(namespace, generateId('chunk')), {
          source: chunk.source,
          text: piece,
        });
      }
    }
  }

  /**
   * Search a namespace with the best available strategy and return the top-k
   * chunks with scores (keyword scores normalized to 0..1, cosine scores kept
   * as-is). See the module doc for the strategy priority.
   */
  async search(query: string, k = 5, namespace?: string): Promise<RetrievedChunk[]> {
    const ns = namespace ?? DEFAULT_NAMESPACE;

    // 1) Remote vector adapter (needs an embedder to embed the query first).
    if (this.adapter && this.embedder) {
      try {
        const [queryEmbedding] = await this.embedder([query]);
        const matches = await this.adapter.search(queryEmbedding, k);
        return matches.map((match) => ({
          source: match.source ?? match.id,
          text: match.text,
          score: match.score,
        }));
      } catch {
        // Adapter failures degrade to the local strategies below.
      }
    }

    // 2) Local embedding ranking.
    if (this.embedder) {
      try {
        const results = await this.embeddingSearch(query, k, ns);
        if (results !== undefined) return results;
      } catch {
        // Embedder failures degrade to keyword scoring below.
      }
    }

    // 3) Keyword fallback.
    return this.keywordSearch(query, k, ns);
  }

  /** Remove every chunk of a namespace. */
  async clearNamespace(namespace: string): Promise<void> {
    const keys = await this.store.keys(namespacePrefix(namespace));
    for (const key of keys) {
      await this.store.remove(key);
    }
  }

  /**
   * Embed the query plus any chunk lacking a stored embedding, then rank all
   * chunks of the namespace by cosine similarity. Returns `undefined` when the
   * namespace holds no chunks.
   */
  private async embeddingSearch(
    query: string,
    k: number,
    namespace: string,
  ): Promise<RetrievedChunk[] | undefined> {
    const stored = await this.loadNamespace(namespace);
    if (stored.length === 0) return undefined;
    const pending = stored.filter((chunk) => !chunk.embedding);
    let queryEmbedding: number[];
    if (pending.length > 0) {
      const embeddings = await this.embedder!([query, ...pending.map((chunk) => chunk.text)]);
      queryEmbedding = embeddings[0];
      pending.forEach((chunk, index) => {
        chunk.embedding = embeddings[index + 1];
      });
    } else {
      [queryEmbedding] = await this.embedder!([query]);
    }
    return stored
      .map((chunk) => ({
        source: chunk.source,
        text: chunk.text,
        score: cosineSimilarity(queryEmbedding, chunk.embedding ?? []),
      }))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, k));
  }

  /**
   * Keyword scoring: each unique normalized query term contributes its
   * occurrence count in the chunk text; the sum is divided by
   * `sqrt(chunk length)` and the final scores are normalized to 0..1 by the
   * maximum. Returns an empty array for empty queries or zero matches.
   */
  private async keywordSearch(
    query: string,
    k: number,
    namespace: string,
  ): Promise<RetrievedChunk[]> {
    const stored = await this.loadNamespace(namespace);
    if (stored.length === 0) return [];
    const queryTerms = [...new Set(normalizeText(query).split(' ').filter(Boolean))];
    if (queryTerms.length === 0) return [];
    const scored = stored.map((chunk) => {
      const words = normalizeText(chunk.text).split(' ').filter(Boolean);
      let termCount = 0;
      for (const term of queryTerms) {
        for (const word of words) {
          if (word === term) termCount++;
        }
      }
      return {
        source: chunk.source,
        text: chunk.text,
        score: termCount / Math.sqrt(Math.max(chunk.text.length, 1)),
      };
    });
    const maxScore = Math.max(...scored.map((entry) => entry.score));
    if (maxScore <= 0) return [];
    return scored
      .map((entry) => ({ ...entry, score: entry.score / maxScore }))
      .sort((a, b) => b.score - a.score)
      .slice(0, Math.max(0, k));
  }

  /** Load every chunk record of a namespace. */
  private async loadNamespace(namespace: string): Promise<StoredChunk[]> {
    const keys = await this.store.keys(namespacePrefix(namespace));
    const chunks: StoredChunk[] = [];
    for (const key of keys) {
      const chunk = await this.store.get<StoredChunk>(key);
      if (chunk) chunks.push(chunk);
    }
    return chunks;
  }
}
