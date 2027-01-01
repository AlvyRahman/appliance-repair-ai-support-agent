import "server-only";

import { randomUUID } from "node:crypto";

export type PipelineLogLevel = "info" | "warn" | "error";

export interface PipelineLogEvent {
  traceId: string;
  stage: string;
  level?: PipelineLogLevel;
  outcome?: string;
  durationMs?: number;
  messageId?: number;
  chunkIds?: number[];
  scores?: number[];
  sourceFile?: string;
  section?: string | null;
  category?: string | null;
  effectiveDate?: string | null;
  returnedText?: string;
  documentCount?: number;
  excludedCount?: number;
  chunkCount?: number;
  candidateCount?: number;
  validatedCount?: number;
  relevantCount?: number;
  resultCount?: number;
  matchCount?: number;
  minSimilarity?: number;
  embeddingDimensions?: number;
  toolName?: string;
  reasonCode?: string;
  errorName?: string;
  errorCode?: string | number;
  model?: string;
  promptVersion?: string;
  inputTokens?: number;
  outputTokens?: number;
  finishReason?: string;
  stepCount?: number;
  statusCode?: number;
}

export function safeErrorLogFields(error: unknown): Pick<PipelineLogEvent, "errorName" | "errorCode" | "statusCode"> {
  const details = typeof error === "object" && error !== null
    ? error as Record<string, unknown>
    : {};
  const errorName = error instanceof Error
    ? error.name
    : typeof details.name === "string"
      ? details.name
      : "Error";

  return {
    errorName,
    ...(typeof details.code === "string" || typeof details.code === "number"
      ? { errorCode: details.code }
      : {}),
    ...(typeof details.statusCode === "number" ? { statusCode: details.statusCode } : {}),
  };
}

export function createTraceId(): string {
  return randomUUID();
}

export function logPipelineEvent(event: PipelineLogEvent): void {
  const level = event.level ?? "info";
  const { returnedText, ...metadata } = event;
  const serialized = JSON.stringify({
    timestamp: new Date().toISOString(),
    level,
    ...metadata,
    ...(process.env.NODE_ENV === "development" && returnedText !== undefined
      ? { returnedText }
      : {}),
  });
  const useColor = process.env.NODE_ENV !== "production";
  const label = event.toolName
    ? `\u001b[1;96m[${event.stage}]\u001b[0m \u001b[1;95m${event.toolName}\u001b[0m`
    : `\u001b[1;96m[${event.stage}]\u001b[0m`;
  const output = useColor ? `${label} ${serialized}` : serialized;

  if (level === "error") console.error(output);
  else if (level === "warn") console.warn(output);
  else console.info(output);
}
