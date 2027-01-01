import "server-only";

import { google } from "@ai-sdk/google";
import { generateText, stepCountIs, type LanguageModel } from "ai";
import { CHAT_MODEL } from "@/lib/ai/models";
import { buildSystemPrompt } from "@/lib/ai/system-prompt";
import { detectSafetyIssue, getSafetyReply } from "@/lib/ai/safety";
import { buildSupportTools, buildEvidenceMetadata, createTurnCollector } from "@/lib/ai/tools";
import { getModelEnv } from "@/lib/env";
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

function sanitizeError(err: unknown) {
  const e = err as { name?: string; statusCode?: number; code?: string; message?: string };
  return {
    name: e?.name ?? "Error",
    statusCode: e?.statusCode,
    code: e?.code,
  };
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
  const { text } = await generateText({
    model,
    system: buildSystemPrompt(),
    messages: params.history,
    tools,
    stopWhen: stepCountIs(5),
  });

  if (!text || !text.trim()) {
    throw new Error("Model returned an empty response");
  }
  return text;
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
}): Promise<{ reply: string; usedFallback: boolean }> {
  await saveMessage({
    conversationId: params.conversationId,
    role: "user",
    content: params.message,
    metadata: params.clientHash ? { client_hash: params.clientHash } : {},
  });

  // Deterministic safety guard before any model call.
  const safetyKind = detectSafetyIssue(params.message);
  if (safetyKind) {
    const reply = getSafetyReply(safetyKind);
    await saveMessage({
      conversationId: params.conversationId,
      role: "assistant",
      content: reply,
      metadata: {},
    });
    await touchConversation(params.conversationId);
    return { reply, usedFallback: false };
  }

  let initialVerificationState = null as Awaited<ReturnType<typeof getOrderVerificationMetadata>>;
  let history: Array<{ role: "user" | "assistant"; content: string }> = [];
  try {
    [initialVerificationState, history] = await Promise.all([
      getOrderVerificationMetadata(params.conversationId),
      loadRecentMessages(params.conversationId, MAX_HISTORY_MESSAGES),
    ]);
  } catch (err) {
    console.error("[chat] failed to load conversation context, returning safe fallback", sanitizeError(err));
    const reply = MODEL_FALLBACK_REPLY;
    try {
      await saveMessage({
        conversationId: params.conversationId,
        role: "assistant",
        content: reply,
        metadata: { fallback: true },
      });
      await touchConversation(params.conversationId);
    } catch {
      // never leak DB internals to caller
    }
    return { reply, usedFallback: true };
  }

  const collector = createTurnCollector(initialVerificationState);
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
    console.error("[chat] model/tool call failed, returning safe fallback", sanitizeError(err));
  }

  const evidence = buildEvidenceMetadata(collector);
  const assistantMetadata: Record<string, unknown> = {};
  if (usedFallback) assistantMetadata.fallback = true;
  if (collector.verificationState) assistantMetadata.order_verification = collector.verificationState;
  if (!usedFallback && evidence) Object.assign(assistantMetadata, evidence);

  try {
    await saveMessage({
      conversationId: params.conversationId,
      role: "assistant",
      content: reply,
      metadata: assistantMetadata,
    });
    await touchConversation(params.conversationId);
  } catch (err) {
    console.error("[chat] failed to persist assistant message", sanitizeError(err));
    // If we already have a safe reply, return it; caller gets no DB leak.
  }

  return { reply, usedFallback };
}
