export { getEmbedder, embedderStatus, EMBEDDING_DIMENSIONS } from "./embeddings";
export type { Embedder, EmbedderStatus } from "./embeddings";
export { chunkText } from "./chunk";
export {
  ingestDocument,
  listDocuments,
  getDocument,
  deleteDocument,
  deleteDocumentsBySource,
  listCollections,
} from "./ingest";
export type {
  IngestInput,
  IngestResult,
  DocumentSummary,
  DocumentDetail,
} from "./ingest";
export {
  registerSource,
  registerSourceFamily,
  getSource,
  listSources,
  syncSource,
  describeSync,
  teamsNotesSource,
  githubDocsSources,
  TEAMS_NOTES_COLLECTION,
  GITHUB_TOKEN_ENV,
} from "./sources";
export type {
  KnowledgeSource,
  SourceDocument,
  SourceItem,
  SourceListing,
  SourceInfo,
  SyncResult,
} from "./sources";
export { retrieveChunks, chunksToContext } from "./retrieve";
export { accessPredicate, collectionReadable } from "./access";
export type { RetrievedChunk, RetrieveOptions } from "./retrieve";
