import "server-only";

import { google } from "@ai-sdk/google";
import { generateText, stepCountIs, type LanguageModel } from "ai";
import { CHAT_MODEL } from "@/lib/ai/models";
import { buildSystemPrompt, PROMPT_VERSION } from "@/lib/ai/system-prompt";
import { detectSafetyIssue, getSafetyReply } from "@/lib/ai/safety";
import { buildSupportTools, buildEvidenceMetadata, createTurnCollector } from "@/lib/ai/tools";
import { getModelEnv } from "@/lib/env";
import {
  createTraceId,
  logPipelineEvent,
  safeErrorLogFields,
} from "@/lib/logging/structured-log";
import {
  getOrderVerificationMetadata,
  loadRecentMessages,
  saveMessage,
  touchConversation,
} from "@/lib/services/conversation-service";

const MAX_HISTORY_MESSAGES = 10;

export const MODEL_FALLBACK_REPLY =
  "Sorry, our chat assistant is temporarily unable to generate a reply. " +
  "Please try again shortly or call our office on (555) 010-0100 for help.";

function getModelLogName(model: LanguageModel): string {
  if (typeof model === "string") return model;
  if ("modelId" in model && typeof model.modelId === "string") return model.modelId;
  return "injected";
}

export async function runSupportAgent(params: {
  history: Array<{ role: "user" | "assistant"; content: string }>;
  model?: LanguageModel;
  conversationId: string;
  collector: ReturnType<typeof createTurnCollector>;
}): Promise<string> {
  let model = params.model;
  if (!model) {
    getModelEnv(); // validate key presence only when using real default model
    model = google(CHAT_MODEL);
  }

  const tools = buildSupportTools({ conversationId: params.conversationId, collector: params.collector });
  const startedAt = Date.now();
  const modelName = getModelLogName(model);
  try {
    const result = await generateText({
      model,
      system: buildSystemPrompt(),
      messages: params.history,
      tools,
      stopWhen: stepCountIs(5),
    });

    if (!result.text || !result.text.trim()) {
      throw new Error("Model returned an empty response");
    }

    logPipelineEvent({
      traceId: params.collector.traceId,
      stage: "generation",
      outcome: "success",
      durationMs: Date.now() - startedAt,
      model: modelName,
      promptVersion: PROMPT_VERSION,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      finishReason: result.finishReason,
      stepCount: result.steps.length,
      returnedText: result.text,
    });
    return result.text;
  } catch (err) {
    logPipelineEvent({
      traceId: params.collector.traceId,
      stage: "generation",
      level: "error",
      outcome: "failed",
      durationMs: Date.now() - startedAt,
      model: modelName,
      promptVersion: PROMPT_VERSION,
      ...safeErrorLogFields(err),
    });
    throw err;
  }
}

/**
 * One non-streaming chat turn (streaming is postponed):
 * save user message -> safety short-circuit OR tool-using model -> save assistant message -> touch conversation.
 */
export async function runChatTurn(params: {
  conversationId: string;
  message: string;
  model?: LanguageModel;
  clientHash?: string;
  traceId?: string;
}): Promise<{ reply: string; usedFallback: boolean }> {
  const traceId = params.traceId ?? createTraceId();
  const turnStartedAt = Date.now();
  logPipelineEvent({ traceId, stage: "chat_turn", outcome: "started" });

  const userSaveStartedAt = Date.now();
  await saveMessage({
    conversationId: params.conversationId,
    role: "user",
    content: params.message,
    metadata: params.clientHash ? { client_hash: params.clientHash } : {},
  });
  logPipelineEvent({
    traceId,
    stage: "persistence",
    outcome: "user_message_saved",
    durationMs: Date.now() - userSaveStartedAt,
  });

  // Deterministic safety guard before any model call.
  const safetyKind = detectSafetyIssue(params.message);
  if (safetyKind) {
    const reply = getSafetyReply(safetyKind);
    await saveMessage({
      conversationId: params.conversationId,
      role: "assistant",
      content: reply,
      metadata: { pipeline_trace_id: traceId },
    });
    await touchConversation(params.conversationId);
    logPipelineEvent({
      traceId,
      stage: "safety",
      outcome: "short_circuit",
      durationMs: Date.now() - turnStartedAt,
    });
    return { reply, usedFallback: false };
  }

  let initialVerificationState = null as Awaited<ReturnType<typeof getOrderVerificationMetadata>>;
  let history: Array<{ role: "user" | "assistant"; content: string }> = [];
  const contextStartedAt = Date.now();
  try {
    [initialVerificationState, history] = await Promise.all([
      getOrderVerificationMetadata(params.conversationId),
      loadRecentMessages(params.conversationId, MAX_HISTORY_MESSAGES),
    ]);
    logPipelineEvent({
      traceId,
      stage: "context",
      outcome: "loaded",
      durationMs: Date.now() - contextStartedAt,
    });
  } catch (err) {
    logPipelineEvent({
      traceId,
      stage: "context",
      level: "error",
      outcome: "failed",
      durationMs: Date.now() - contextStartedAt,
      ...safeErrorLogFields(err),
    });
    const reply = MODEL_FALLBACK_REPLY;
    try {
      await saveMessage({
        conversationId: params.conversationId,
        role: "assistant",
        content: reply,
        metadata: { fallback: true, pipeline_trace_id: traceId },
      });
      await touchConversation(params.conversationId);
    } catch (persistError) {
      logPipelineEvent({
        traceId,
        stage: "persistence",
        level: "error",
        outcome: "fallback_save_failed",
        ...safeErrorLogFields(persistError),
      });
    }
    return { reply, usedFallback: true };
  }

  const collector = createTurnCollector(initialVerificationState, traceId);
  let reply: string;
  let usedFallback = false;
  try {
    reply = await runSupportAgent({
      history,
      model: params.model,
      conversationId: params.conversationId,
      collector,
    });
  } catch (err) {
    usedFallback = true;
    reply = MODEL_FALLBACK_REPLY;
    logPipelineEvent({
      traceId,
      stage: "chat_turn",
      level: "warn",
      outcome: "model_fallback",
      ...safeErrorLogFields(err),
    });
  }

  const evidence = buildEvidenceMetadata(collector);
  const assistantMetadata: Record<string, unknown> = { pipeline_trace_id: traceId };
  if (usedFallback) assistantMetadata.fallback = true;
  if (collector.verificationState) assistantMetadata.order_verification = collector.verificationState;
  if (!usedFallback && evidence) Object.assign(assistantMetadata, evidence);

  try {
    const assistantMessage = await saveMessage({
      conversationId: params.conversationId,
      role: "assistant",
      content: reply,
      metadata: assistantMetadata,
    });
    await touchConversation(params.conversationId);
    logPipelineEvent({
      traceId,
      stage: "final_response",
      outcome: usedFallback ? "fallback_saved" : "saved",
      durationMs: Date.now() - turnStartedAt,
      messageId: assistantMessage.id,
      statusCode: 200,
    });
  } catch (err) {
    logPipelineEvent({
      traceId,
      stage: "persistence",
      level: "error",
      outcome: "assistant_save_failed",
      ...safeErrorLogFields(err),
    });
  }

  return { reply, usedFallback };
}
