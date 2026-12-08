/**
 * Barrel for the FormPilot knowledge layer: Markdown memory, document
 * parsing, RAG retrieval, attachments and vector store adapters.
 */
export { MarkdownMemory } from './markdown-memory';
export { AttachmentManager, type AttachmentSummary } from './attachment-manager';
export { RetrievalEngine, cosineSimilarity, type StoredChunk } from './retrieval-engine';
export { parseDocument, type ParsedDocument } from './document-parser';
export type { VectorAdapter, VectorAdapterChunk, VectorAdapterMatch } from './vector-adapters/types';
export { LocalVectorAdapter } from './vector-adapters/local-store';
export { ChromaVectorAdapter } from './vector-adapters/chroma';
export { QdrantVectorAdapter } from './vector-adapters/qdrant';
