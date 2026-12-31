/**
 * Embedding model config. gemini-embedding-001 embeds each input independently (unlike
 * gemini-embedding-2 which aggregates batches). outputDimensionality=1536 matches
 * knowledge_chunks.embedding vector(1536) in the migrations.
 */
export const EMBEDDING_MODEL = "gemini-embedding-001" as const;
export const EMBEDDING_DIMENSIONS = 1536 as const;

/**
 * Basic chat LLM. gemini-3.5-flash-lite is on the Gemini free tier and is Google's
 * recommended Flash-Lite model for new API keys (gemini-2.5-flash-lite rejects new keys).
 * Supports tool calling for later stages.
 */
export const CHAT_MODEL = "gemini-3.5-flash-lite" as const;
