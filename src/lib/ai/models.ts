/**
 * Embedding model config. gemini-embedding-001 embeds each input independently (unlike
 * gemini-embedding-2 which aggregates batches). outputDimensionality=1536 matches
 * knowledge_chunks.embedding vector(1536) in the migrations.
 */
export const EMBEDDING_MODEL = "gemini-embedding-001" as const;
export const EMBEDDING_DIMENSIONS = 1536 as const;

/**
 * Basic chat LLM. gemini-2.5-flash-lite is on the Gemini free tier and cheapest paid tier
 * ($0.10 / 1M input, $0.40 / 1M output tokens) with tool-calling support for later stages.
 */
export const CHAT_MODEL = "gemini-2.5-flash-lite" as const;
