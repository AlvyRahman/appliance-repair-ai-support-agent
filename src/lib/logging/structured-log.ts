import "server-only";

import { randomUUID } from "node:crypto";

export interface PipelineLogEvent {
  traceId: string;
  stage: string;
  outcome?: string;
  durationMs?: number;
  messageId?: number;
  chunkIds?: number[];
  scores?: number[];
  toolName?: string;
  errorName?: string;
  errorCode?: string | number;
  model?: string;
  promptVersion?: string;
  inputTokens?: number;
  outputTokens?: number;
  statusCode?: number;
}

export function createTraceId(): string {
  return randomUUID();
}

export function logPipelineEvent(event: PipelineLogEvent): void {
  console.info(JSON.stringify({
    timestamp: new Date().toISOString(),
    ...event,
  }));
}
