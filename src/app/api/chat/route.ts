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
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    const limits = getChatLimitEnv();
    const parsed = parseChatRequest(rawBody, limits.CHAT_MAX_MESSAGE_LENGTH);
    if (!parsed.success) {
      const tooLong = parsed.error.issues.some(
        (issue) => issue.path[0] === "message" && issue.code === "too_big",
      );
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
      return tooManyRequests(clientLimit.retryAfterSeconds);
    }

    let conversationId: string;
    if (requestedConversationId) {
      // A conversation UUID alone never authorizes access; require its valid signed cookie.
      const cookieStore = await cookies();
      const rawCookie = cookieStore.get(conversationCookieName(requestedConversationId))?.value;
      if (!verifyConversationCookie(rawCookie, requestedConversationId)) {
        return NextResponse.json(
          { error: "You do not have access to this conversation." },
          { status: 403 },
        );
      }

      const existing = await getConversationById(requestedConversationId);
      if (!existing) {
        return NextResponse.json({ error: "Conversation not found." }, { status: 404 });
      }
      conversationId = existing.id;

      const conversationLimit = await checkConversationRateLimit(conversationId);
      if (!conversationLimit.allowed) {
        return tooManyRequests(conversationLimit.retryAfterSeconds);
      }
    } else {
      const created = await createConversation();
      conversationId = created.id;
    }

    const { reply } = await runChatTurn({ conversationId, message, clientHash });
    const response = NextResponse.json({ conversationId, message: reply });

    // Mint on creation and refresh maxAge on subsequent authenticated turns.
    const cookie = buildConversationCookie(conversationId);
    response.cookies.set(cookie.name, cookie.value, cookie.options);

    return response;
  } catch (err) {
    const e = err as { name?: string; code?: string };
    console.error("[api/chat] request failed", {
      name: e?.name ?? "Error",
      code: e?.code,
      message: err instanceof Error ? err.message : undefined,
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
