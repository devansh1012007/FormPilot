import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ChromaVectorAdapter } from '../../src/knowledge/vector-adapters/chroma';
import { QdrantVectorAdapter } from '../../src/knowledge/vector-adapters/qdrant';
import type { VectorAdapterChunk } from '../../src/knowledge/vector-adapters/types';

/** Constant embedder: every text maps to a fixed vector. */
const embedder = async (texts: string[]): Promise<number[][]> => texts.map(() => [1, 0]);

interface RecordedCall {
  url: string;
  init: RequestInit;
}

function recordFetch(responses: { status?: number; body?: unknown }[] = []) {
  const calls: RecordedCall[] = [];
  const mock = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    calls.push({ url: String(url), init: init ?? ({} as RequestInit) });
    const response = responses[Math.min(calls.length - 1, responses.length - 1)] ?? { status: 200, body: {} };
    return {
      ok: (response.status ?? 200) >= 200 && (response.status ?? 200) < 300,
      status: response.status ?? 200,
      statusText: 'Status Text',
      json: async () => response.body ?? {},
    } as Response;
  });
  vi.stubGlobal('fetch', mock);
  return { calls, mock };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ChromaVectorAdapter request shapes', () => {
  const chunks: VectorAdapterChunk[] = [
    { id: 'c1', text: 'first chunk', embedding: [1, 0], metadata: { source: 'doc.md' } },
    { id: 'c2', text: 'second chunk', embedding: [0, 1] },
  ];

  it('POSTs wrapped points to the collection upsert endpoint', async () => {
    const { calls } = recordFetch([{ status: 200, body: {} }]);
    const adapter = new ChromaVectorAdapter('http://chroma:8000', 'formpilot', embedder);
    await adapter.upsert(chunks);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.url).toBe('http://chroma:8000/api/v1/collections/formpilot/upsert');
    expect(call.init.method).toBe('POST');
    const body = JSON.parse(String(call.init.body)) as {
      points: { id: string; embedding: number[]; metadata: Record<string, unknown> }[];
    };
    expect(body.points).toHaveLength(2);
    expect(body.points[0]).toEqual({
      id: 'c1',
      embedding: [1, 0],
      metadata: { source: 'doc.md', text: 'first chunk' },
    });
    // Metadata defaults the source to the chunk id when absent.
    expect(body.points[1].metadata).toEqual({ source: 'c2', text: 'second chunk' });
  });

  it('POSTs query_embeddings and n_results to the query endpoint', async () => {
    const { calls } = recordFetch([
      {
        status: 200,
        body: {
          ids: [['c1', 'c2']],
          documents: [['first chunk', 'second chunk']],
          metadatas: [[{ source: 'doc.md' }, null]],
          distances: [[0.25, 0.5]],
        },
      },
    ]);
    const adapter = new ChromaVectorAdapter('http://chroma:8000', 'formpilot', embedder);
    const matches = await adapter.search([1, 0], 2);

    expect(calls[0].url).toBe('http://chroma:8000/api/v1/collections/formpilot/query');
    const body = JSON.parse(String(calls[0].init.body)) as {
      query_embeddings: number[][];
      n_results: number;
    };
    expect(body.query_embeddings).toEqual([[1, 0]]);
    expect(body.n_results).toBe(2);

    expect(matches).toEqual([
      { id: 'c1', text: 'first chunk', score: 0.75, source: 'doc.md' },
      { id: 'c2', text: 'second chunk', score: 0.5, source: undefined },
    ]);
  });

  it('throws a descriptive error on non-2xx responses', async () => {
    recordFetch([{ status: 500, body: {} }]);
    const adapter = new ChromaVectorAdapter('http://chroma:8000', 'formpilot', embedder);
    await expect(adapter.search([1, 0], 1)).rejects.toThrow(/Chroma search failed/);
  });

  it('throws a descriptive error when fetch rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down');
      }),
    );
    const adapter = new ChromaVectorAdapter('http://chroma:8000', 'formpilot', embedder);
    await expect(adapter.upsert(chunks)).rejects.toThrow(/Chroma upsert failed/);
  });
});

describe('QdrantVectorAdapter request shapes', () => {
  const chunks: VectorAdapterChunk[] = [
    { id: 'q1', text: 'first point', embedding: [1, 0], metadata: { source: 'doc.md' } },
    { id: 'q2', text: 'second point', embedding: [0, 1] },
  ];

  it('PUTs { points: [{ id, vector, payload }] } to the collection points endpoint', async () => {
    const { calls } = recordFetch([{ status: 200, body: {} }]);
    const adapter = new QdrantVectorAdapter('http://qdrant:6333', 'formpilot', embedder);
    await adapter.upsert(chunks);

    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call.url).toBe('http://qdrant:6333/collections/formpilot/points');
    expect(call.init.method).toBe('PUT');
    const body = JSON.parse(String(call.init.body)) as {
      points: { id: string; vector: number[]; payload: Record<string, unknown> }[];
    };
    expect(body.points).toHaveLength(2);
    expect(body.points[0]).toEqual({
      id: 'q1',
      vector: [1, 0],
      payload: { source: 'doc.md', text: 'first point' },
    });
    expect(body.points[1].payload).toEqual({ source: 'q2', text: 'second point' });
  });

  it('POSTs { vector, limit, with_payload } to the points search endpoint', async () => {
    const { calls } = recordFetch([
      {
        status: 200,
        body: {
          result: [
            { id: 'q1', score: 0.9, payload: { source: 'doc.md', text: 'first point' } },
            { id: 'q2', score: 0.4, payload: { source: 'other.md', text: 'second point' } },
          ],
        },
      },
    ]);
    const adapter = new QdrantVectorAdapter('http://qdrant:6333', 'formpilot', embedder);
    const matches = await adapter.search([1, 0], 2);

    expect(calls[0].url).toBe('http://qdrant:6333/collections/formpilot/points/search');
    const body = JSON.parse(String(calls[0].init.body)) as {
      vector: number[];
      limit: number;
      with_payload: boolean;
    };
    expect(body.vector).toEqual([1, 0]);
    expect(body.limit).toBe(2);
    expect(body.with_payload).toBe(true);

    expect(matches).toEqual([
      { id: 'q1', text: 'first point', score: 0.9, source: 'doc.md' },
      { id: 'q2', text: 'second point', score: 0.4, source: 'other.md' },
    ]);
  });

  it('throws a descriptive error on non-2xx responses', async () => {
    recordFetch([{ status: 404, body: {} }]);
    const adapter = new QdrantVectorAdapter('http://qdrant:6333', 'formpilot', embedder);
    await expect(adapter.upsert(chunks)).rejects.toThrow(/Qdrant upsert failed/);
  });

  it('throws a descriptive error when fetch rejects', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        throw new TypeError('network down');
      }),
    );
    const adapter = new QdrantVectorAdapter('http://qdrant:6333', 'formpilot', embedder);
    await expect(adapter.search([1, 0], 1)).rejects.toThrow(/Qdrant search failed/);
  });
});
