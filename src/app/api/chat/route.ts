import { NextResponse } from "next/server";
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
    return NextResponse.json({ conversationId, message: reply });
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
