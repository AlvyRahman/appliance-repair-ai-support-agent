import "server-only";

import { google } from "@ai-sdk/google";
import { generateText, type LanguageModel } from "ai";
import { CHAT_MODEL } from "@/lib/ai/models";
import { getModelEnv } from "@/lib/env";
import {
  loadRecentMessages,
  saveMessage,
  touchConversation,
} from "@/lib/services/conversation-service";

const MAX_HISTORY_MESSAGES = 10;

// Minimal placeholder prompt for the basic chat loop; full grounded system prompt is CORE_CHECKLIST section 3.
const BASIC_SYSTEM_PROMPT =
  "You are the customer support assistant for Tidewell Appliance Repair in Harlow Bay. " +
  "Be short, friendly and clear. Do not invent prices, policies, availability or order details; " +
  "if you do not know, say the office team will confirm.";

export const MODEL_FALLBACK_REPLY =
  "Sorry, our chat assistant is temporarily unable to generate a reply. " +
  "Please try again shortly or call our office on (555) 010-0100 for help.";

export async function generateBasicSupportReply(params: {
  history: Array<{ role: "user" | "assistant"; content: string }>;
  model?: LanguageModel;
}): Promise<string> {
  // Resolve default model only when none is injected (tests can inject a mock model without an API key).
  let model = params.model;
  if (!model) {
    // Validate key presence up front so a missing key takes the same safe fallback path.
    getModelEnv();
    model = google(CHAT_MODEL);
  }

  const { text } = await generateText({
    model,
    system: BASIC_SYSTEM_PROMPT,
    messages: params.history,
  });

  if (!text.trim()) {
    throw new Error("Model returned an empty response");
  }
  return text;
}

/**
 * One non-streaming chat turn (streaming is on the CORE_CHECKLIST postponed list):
 * save user message -> run model -> save assistant message -> touch conversation.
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

  const history = await loadRecentMessages(
    params.conversationId,
    MAX_HISTORY_MESSAGES,
  );

  let reply: string;
  let usedFallback = false;
  try {
    reply = await generateBasicSupportReply({ history, model: params.model });
  } catch (err) {
    usedFallback = true;
    reply = MODEL_FALLBACK_REPLY;
    const e = err as { name?: string; statusCode?: number; code?: string };
    console.error("[chat] model call failed, returning safe fallback", {
      name: e?.name ?? "Error",
      message: err instanceof Error ? err.message : String(err),
      statusCode: e?.statusCode,
      code: e?.code,
    });
  }

  // Persist the exact assistant text shown to the customer so staff transcripts match.
  await saveMessage({
    conversationId: params.conversationId,
    role: "assistant",
    content: reply,
    metadata: usedFallback ? { fallback: true } : {},
  });
  await touchConversation(params.conversationId);

  return { reply, usedFallback };
}
