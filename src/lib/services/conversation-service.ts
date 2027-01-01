import "server-only";

import { getSupabaseAdmin } from "@/lib/db/supabase";
import {
  parseStoredVerificationMetadata,
  type OrderVerificationMetadata,
} from "@/lib/validation/order";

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

/**
 * Loads the most recent order verification state stored on messages.metadata.order_verification.
 * Returns null when no verification has occurred yet in this conversation.
 */
export async function getOrderVerificationMetadata(
  conversationId: string,
): Promise<OrderVerificationMetadata | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("messages")
    .select("id, metadata")
    .eq("conversation_id", conversationId)
    .order("id", { ascending: false })
    .limit(50);

  if (error) {
    throw new Error(`getOrderVerificationMetadata failed: ${error.message}`);
  }

  for (const row of (data ?? []) as Array<{ metadata: Record<string, unknown> | null }>) {
    if (row.metadata && typeof row.metadata === "object" && "order_verification" in row.metadata) {
      return parseStoredVerificationMetadata(row.metadata.order_verification);
    }
  }
  return null;
}

/**
 * Merges fields into the latest message's metadata for a conversation (used to persist
 * order_verification state without storing secrets). Preserves existing keys (e.g. client_hash).
 */
export async function mergeLatestMessageMetadata(
  conversationId: string,
  patch: Record<string, unknown>,
): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from("messages")
    .select("id, metadata")
    .eq("conversation_id", conversationId)
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`mergeLatestMessageMetadata lookup failed: ${error.message}`);
  if (!data) throw new Error(`mergeLatestMessageMetadata: no messages for conversation ${conversationId}`);
  const current = (data.metadata && typeof data.metadata === "object") ? (data.metadata as Record<string, unknown>) : {};
  const { error: upErr } = await supabase
    .from("messages")
    .update({ metadata: { ...current, ...patch } })
    .eq("id", data.id);
  if (upErr) throw new Error(`mergeLatestMessageMetadata update failed: ${upErr.message}`);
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
