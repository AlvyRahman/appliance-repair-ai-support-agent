import "server-only";

import { getSupabaseAdmin } from "@/lib/db/supabase";

export type MessageRole = "user" | "assistant";
export type ConversationStatus = "open" | "handed_off" | "closed";

export interface ConversationRow {
  id: string;
  status: ConversationStatus;
  customer_name: string | null;
  customer_contact: string | null;
  created_at: string;
  updated_at: string;
  last_message_at: string | null;
}

export interface MessageRow {
  id: number;
  conversation_id: string;
  role: MessageRole;
  content: string;
  metadata: Record<string, unknown>;
  created_at: string;
}

/** Creates a new open conversation with server-generated UUID (DB_DESIGN section 6). */
export async function createConversation(): Promise<ConversationRow> {
  const { data, error } = await getSupabaseAdmin()
    .from("conversations")
    .insert({})
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(`createConversation failed: ${error?.message ?? "no row returned"}`);
  }
  return data as ConversationRow;
}

export async function getConversationById(
  conversationId: string,
): Promise<ConversationRow | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("conversations")
    .select("*")
    .eq("id", conversationId)
    .maybeSingle();

  if (error) {
    throw new Error(`getConversationById failed: ${error.message}`);
  }
  return (data as ConversationRow | null) ?? null;
}

export async function saveMessage(params: {
  conversationId: string;
  role: MessageRole;
  content: string;
  metadata?: Record<string, unknown>;
}): Promise<MessageRow> {
  const { data, error } = await getSupabaseAdmin()
    .from("messages")
    .insert({
      conversation_id: params.conversationId,
      role: params.role,
      content: params.content,
      metadata: params.metadata ?? {},
    })
    .select("*")
    .single();

  if (error || !data) {
    throw new Error(`saveMessage failed: ${error?.message ?? "no row returned"}`);
  }
  return data as MessageRow;
}

/** Returns all messages for a conversation in chronological order (id tiebreak for equal timestamps). */
export async function getConversationTranscript(
  conversationId: string,
): Promise<MessageRow[]> {
  const { data, error } = await getSupabaseAdmin()
    .from("messages")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (error) {
    throw new Error(`getConversationTranscript failed: ${error.message}`);
  }
  return (data ?? []) as MessageRow[];
}

/** Returns the most recent `limit` messages in chronological order for model context. */
export async function loadRecentMessages(
  conversationId: string,
  limit = 10,
): Promise<Array<Pick<MessageRow, "role" | "content">>> {
  const { data, error } = await getSupabaseAdmin()
    .from("messages")
    .select("role, content")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit);

  if (error) {
    throw new Error(`loadRecentMessages failed: ${error.message}`);
  }
  return ((data ?? []) as Array<Pick<MessageRow, "role" | "content">>).reverse();
}

/** Updates last_message_at and updated_at after a message turn. */
export async function touchConversation(conversationId: string): Promise<void> {
  const nowIso = new Date().toISOString();
  const { error } = await getSupabaseAdmin()
    .from("conversations")
    .update({ last_message_at: nowIso, updated_at: nowIso })
    .eq("id", conversationId);

  if (error) {
    throw new Error(`touchConversation failed: ${error.message}`);
  }
}
