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
import {
  createTraceId,
  logPipelineEvent,
  safeErrorLogFields,
} from "@/lib/logging/structured-log";

export const runtime = "nodejs";

function traceResponse(response: NextResponse, traceId: string): NextResponse {
  response.headers.set("X-Trace-Id", traceId);
  return response;
}

function jsonResponse(traceId: string, body: unknown, init?: ResponseInit): NextResponse {
  return traceResponse(NextResponse.json(body, init), traceId);
}

function tooManyRequests(traceId: string, retryAfterSeconds: number) {
  return jsonResponse(
    traceId,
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
      level: "warn",
      outcome: "invalid_json",
      durationMs: Date.now() - requestStartedAt,
      statusCode: 400,
    });
    return jsonResponse(traceId, { error: "Invalid JSON body." }, { status: 400 });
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
        level: "warn",
        outcome: tooLong ? "message_too_long" : "invalid_request",
        durationMs: Date.now() - requestStartedAt,
        statusCode: 400,
      });
      return jsonResponse(
        traceId,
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
        level: "warn",
        outcome: "client_limited",
        durationMs: Date.now() - requestStartedAt,
        statusCode: 429,
      });
      return tooManyRequests(traceId, clientLimit.retryAfterSeconds);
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
          level: "warn",
          outcome: "conversation_cookie_rejected",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 403,
        });
        return jsonResponse(
          traceId,
          { error: "You do not have access to this conversation." },
          { status: 403 },
        );
      }

      const existing = await getConversationById(requestedConversationId);
      if (!existing) {
        logPipelineEvent({
          traceId,
          stage: "conversation",
          level: "warn",
          outcome: "not_found",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 404,
        });
        return jsonResponse(traceId, { error: "Conversation not found." }, { status: 404 });
      }
      conversationId = existing.id;

      const conversationLimit = await checkConversationRateLimit(conversationId);
      if (!conversationLimit.allowed) {
        logPipelineEvent({
          traceId,
          stage: "rate_limit",
          level: "warn",
          outcome: "conversation_limited",
          durationMs: Date.now() - requestStartedAt,
          statusCode: 429,
        });
        return tooManyRequests(traceId, conversationLimit.retryAfterSeconds);
      }
    } else {
      const created = await createConversation();
      conversationId = created.id;
    }

    const { reply } = await runChatTurn({ conversationId, message, clientHash, traceId });
    const response = jsonResponse(traceId, { conversationId, message: reply });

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
    logPipelineEvent({
      traceId,
      stage: "request",
      level: "error",
      outcome: "failed",
      durationMs: Date.now() - requestStartedAt,
      statusCode: 500,
      ...safeErrorLogFields(err),
    });
    return jsonResponse(
      traceId,
      {
        error:
          "We could not process your message right now. Please try again or call (555) 010-0100.",
      },
      { status: 500 },
    );
  }
}
