/**
 * Embedding model config. gemini-embedding-001 embeds each input independently (unlike
 * gemini-embedding-2 which aggregates batches). outputDimensionality=1536 matches
 * knowledge_chunks.embedding vector(1536) in the migrations.
 */
export const EMBEDDING_MODEL = "gemini-embedding-001" as const;
export const EMBEDDING_DIMENSIONS = 1536 as const;
