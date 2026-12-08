/**
 * Per-session attachment handling: parse an uploaded document, index its text
 * into the session's RAG namespace and track it in a session attachment index.
 */
import type { KeyValueStore, RetrievedChunk } from '../shared/types';
import { chunkText } from '../shared/utils';
import { parseDocument } from './document-parser';
import type { RetrievalEngine, StoredChunk } from './retrieval-engine';

/** Summary of one attached document within a session. */
export interface AttachmentSummary {
  name: string;
  chunkCount: number;
}

/** RAG namespace used by a session's attachments. */
function attachmentNamespace(sessionId: string): string {
  return `attachments/${sessionId}`;
}

/** Storage key of a session's attachment index. */
function attachmentIndexKey(sessionId: string): string {
  return `attachments/${sessionId}/index`;
}

export class AttachmentManager {
  private readonly sessionId: string;

  constructor(
    private readonly store: KeyValueStore,
    sessionId: string,
    private readonly retrieval: RetrievalEngine,
  ) {
    this.sessionId = sessionId;
  }

  /**
   * Attach a document: parse it, index its chunks (source = attachment name)
   * in this session's namespace and record it in the attachment index.
   * Attachments with the same name replace the previous summary entry.
   */
  async attach(
    name: string,
    content: string | ArrayBuffer,
    mime?: string,
  ): Promise<AttachmentSummary> {
    const parsed = await parseDocument(name, content, mime);
    const pieces = chunkText(parsed.text);
    if (pieces.length > 0) {
      await this.retrieval.indexChunks(
        pieces.map((text) => ({ source: name, text })),
        attachmentNamespace(this.sessionId),
      );
    }
    const index = (await this.list()).filter((entry) => entry.name !== name);
    const summary: AttachmentSummary = { name, chunkCount: pieces.length };
    index.push(summary);
    await this.store.set(attachmentIndexKey(this.sessionId), index);
    return summary;
  }

  /** List the session's attachment summaries (empty array when none). */
  async list(): Promise<AttachmentSummary[]> {
    return (await this.store.get<AttachmentSummary[]>(attachmentIndexKey(this.sessionId))) ?? [];
  }

  /**
   * Remove an attachment: drop its chunks from the session namespace
   * (identified by their `source` field) and remove its index entry.
   */
  async remove(name: string): Promise<void> {
    const prefix = `rag/${attachmentNamespace(this.sessionId)}/`;
    const keys = await this.store.keys(prefix);
    for (const key of keys) {
      const chunk = await this.store.get<StoredChunk>(key);
      if (chunk?.source === name) {
        await this.store.remove(key);
      }
    }
    const remaining = (await this.list()).filter((entry) => entry.name !== name);
    await this.store.set(attachmentIndexKey(this.sessionId), remaining);
  }

  /**
   * Read back the session's indexed chunks, optionally filtered by attachment
   * name. Scores are 1 (direct reads, not similarity-ranked).
   */
  async getChunks(names?: string[]): Promise<RetrievedChunk[]> {
    const prefix = `rag/${attachmentNamespace(this.sessionId)}/`;
    const keys = (await this.store.keys(prefix)).sort();
    const chunks: RetrievedChunk[] = [];
    for (const key of keys) {
      const chunk = await this.store.get<StoredChunk>(key);
      if (!chunk) continue;
      if (names && !names.includes(chunk.source)) continue;
      chunks.push({ source: chunk.source, text: chunk.text, score: 1 });
    }
    return chunks;
  }
}
