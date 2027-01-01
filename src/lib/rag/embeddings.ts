import "server-only";

import { embed, embedMany } from "ai";
import { google } from "@ai-sdk/google";
import { EMBEDDING_DIMENSIONS, EMBEDDING_MODEL } from "@/lib/ai/models";
import { getModelEnv } from "@/lib/env";

const EMBED_BATCH_SIZE = 20;

export function assertEmbeddingDimensions(vector: number[], label: string): void {
  if (!Array.isArray(vector) || vector.length !== EMBEDDING_DIMENSIONS) {
    throw new Error(
      `${label}: expected embedding of ${EMBEDDING_DIMENSIONS} dimensions, got ${Array.isArray(vector) ? vector.length : typeof vector}`,
    );
  }
  for (let i = 0; i < vector.length; i++) {
    if (!Number.isFinite(vector[i])) {
      throw new Error(`${label}: non-finite value at dimension ${i}`);
    }
  }
}

/** Formats a numeric vector as a pgvector literal for PostgREST RPC parameters. */
export function toPgVectorLiteral(vector: number[]): string {
  assertEmbeddingDimensions(vector, "toPgVectorLiteral");
  return `[${vector.join(",")}]`;
}

/** Embeds document chunks with taskType RETRIEVAL_DOCUMENT in batches of 20. */
export async function embedDocumentTexts(texts: string[]): Promise<number[][]> {
  if (texts.length === 0) return [];
  getModelEnv(); // validate GOOGLE_GENERATIVE_AI_API_KEY presence without logging it
  const model = google.embeddingModel(EMBEDDING_MODEL);
  const out: number[][] = [];

  for (let i = 0; i < texts.length; i += EMBED_BATCH_SIZE) {
    const batch = texts.slice(i, i + EMBED_BATCH_SIZE);
    const { embeddings } = await embedMany({
      model,
      values: batch,
      providerOptions: {
        google: {
          outputDimensionality: EMBEDDING_DIMENSIONS,
          taskType: "RETRIEVAL_DOCUMENT",
        },
      },
    });
    if (embeddings.length !== batch.length) {
      throw new Error(`Embedding batch returned ${embeddings.length} vectors for ${batch.length} inputs`);
    }
    for (let j = 0; j < embeddings.length; j++) {
      assertEmbeddingDimensions(embeddings[j], `document chunk ${i + j}`);
      out.push(embeddings[j]);
    }
  }
  return out;
}

/** Embeds a single search query with taskType RETRIEVAL_QUERY. */
export async function embedQueryText(query: string): Promise<number[]> {
  getModelEnv();
  const { embedding } = await embed({
    model: google.embeddingModel(EMBEDDING_MODEL),
    value: query,
    providerOptions: {
      google: {
        outputDimensionality: EMBEDDING_DIMENSIONS,
        taskType: "RETRIEVAL_QUERY",
      },
    },
  });
  assertEmbeddingDimensions(embedding, "query");
  return embedding;
}
