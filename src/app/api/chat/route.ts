import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  buildConversationCookie,
  conversationCookieName,
  verifyConversationCookie,
} from "@/lib/auth/conversation-cookie";
import { getChatLimitEnv } from "@/lib/env";
import {
  createConversation,
  getConversationById,
} from "@/lib/services/conversation-service";
import { runChatTurn } from "@/lib/services/chat-service";
import {
  checkClientRateLimit,
  checkConversationRateLimit,
  extractClientIp,
  hashClientIp,
} from "@/lib/services/rate-limit-service";
import { parseChatRequest } from "@/lib/validation/chat";
import { createTraceId, logPipelineEvent } from "@/lib/logging/structured-log";

export const runtime = "nodejs";

function tooManyRequests(retryAfterSeconds: number) {
  return NextResponse.json(
    {
      error:
        "Too many messages right now. Please wait a few minutes and try again, or call our office on (555) 010-0100.",
    },
    {
      status: 429,
      headers: { "Retry-After": String(retryAfterSeconds) },
    },
  );
}

export async function POST(request: Request) {
  const traceId = createTraceId();
  const requestStartedAt = Date.now();
  logPipelineEvent({ traceId, stage: "request", outcome: "received" });
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    logPipelineEvent({
      traceId,
      stage: "request",
      outcome: "invalid_json",
      durationMs: Date.now() - requestStartedAt,
      statusCode: 400,
    });
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const limits = getChatLimitEnv();
    const parsed = parseChatRequest(rawBody, limits.CHAT_MAX_MESSAGE_LENGTH);
    if (!parsed.success) {
      const tooLong = parsed.error.issues.some(
        (issue) => issue.path[0] === "message" && issue.code === "too_big",
      );
      logPipelineEvent({
        traceId,
        stage: "validation",
        outcome: tooLong ? "message_too_long" : "invalid_request",
        durationMs: Date.now() - requestStartedAt,
        statusCode: 400,
      });
      return NextResponse.json(
        {
          error: tooLong
            ? `Message is too long. Please keep messages to ${limits.CHAT_MAX_MESSAGE_LENGTH} characters or fewer.`
            : "Invalid chat request. Provide a non-empty message and a valid conversationId.",
        },
        { status: 400 },
      );
    }

    const { message, conversationId: requestedConversationId } = parsed.data;
    const clientHash = hashClientIp(extractClientIp(request));

    // Rate limit by client IP first (including new conversations) before any DB writes or model calls.
    const clientLimit = await checkClientRateLimit(clientHash);
    if (!clientLimit.allowed) {
      logPipelineEvent({
        traceId,
        stage: "rate_limit",
        outcome: "client_limited",
        durationMs: Date.now() - requestStartedAt,
        statusCode: 429,
      });
      return tooManyRequests(clientLimit.retryAfterSeconds);
    }

    let conversationId: string;
    if (requestedConversationId) {
      // A conversation UUID alone never authorizes access; require its valid signed cookie.
      const cookieStore = await cookies();
      const rawCookie = cookieStore.get(conversationCookieName(requestedConversationId))?.value;
      if (!verifyConversationCookie(rawCookie, requestedConversationId)) {
        logPipelineEvent({
          traceId,
          stage: "authorization",
          outcome: "conversation_cookie_rejected",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 403,
        });
        return NextResponse.json(
          { error: "You do not have access to this conversation." },
          { status: 403 },
        );
      }

      const existing = await getConversationById(requestedConversationId);
      if (!existing) {
        logPipelineEvent({
          traceId,
          stage: "conversation",
          outcome: "not_found",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 404,
        });
        return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
      }
      conversationId = existing.id;

      const conversationLimit = await checkConversationRateLimit(conversationId);
      if (!conversationLimit.allowed) {
        logPipelineEvent({
          traceId,
          stage: "rate_limit",
          outcome: "conversation_limited",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 429,
        });
        return tooManyRequests(conversationLimit.retryAfterSeconds);
      }
    } else {
      const created = await createConversation();
      conversationId = created.id;
    }

    const { reply } = await runChatTurn({ conversationId, message, clientHash, traceId });
    const response = NextResponse.json({ conversationId, message: reply });

    // Mint on creation and refresh maxAge on subsequent authenticated turns.
    const cookie = buildConversationCookie(conversationId);
    response.cookies.set(cookie.name, cookie.value, cookie.options);

    logPipelineEvent({
      traceId,
      stage: "request",
      outcome: "completed",
      durationMs: Date.now() - requestStartedAt,
      statusCode: 200,
    });
    return response;
  } catch (err) {
    const e = err as { name?: string; code?: string; statusCode?: number };
    logPipelineEvent({
      traceId,
      stage: "request",
      outcome: "failed",
      durationMs: Date.now() - requestStartedAt,
      statusCode: 500,
      errorName: e?.name ?? "Error",
      errorCode: e?.code,
    });
    return NextResponse.json(
      {
        error:
          "We could not process your message right now. Please try again or call (555) 010-0100.",
      },
      { status: 500 },
    );
  }
}
