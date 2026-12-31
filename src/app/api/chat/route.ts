import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  buildConversationCookie,
  conversationCookieName,
  verifyConversationCookie,
} from "@/lib/auth/conversation-cookie";
import {
  createConversation,
  getConversationById,
} from "@/lib/services/conversation-service";
import { runChatTurn } from "@/lib/services/chat-service";
import { chatRequestSchema } from "@/lib/validation/chat";

export const runtime = "nodejs";

export async function POST(request: Request) {
  let rawBody: unknown;
  try {
    rawBody = await request.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = chatRequestSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid chat request. Provide a non-empty message and a valid conversationId." },
      { status: 400 },
    );
  }

  const { message, conversationId: requestedConversationId } = parsed.data;

  try {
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
    } else {
      const created = await createConversation();
      conversationId = created.id;
    }

    const { reply } = await runChatTurn({ conversationId, message });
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
