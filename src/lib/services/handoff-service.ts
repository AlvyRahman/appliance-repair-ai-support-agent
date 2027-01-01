import "server-only";

import { getSupabaseAdmin } from "@/lib/db/supabase";
import {
  createHandoffInputSchema,
  HANDOFF_CONFIRMATION_MESSAGE,
  type CreateHandoffInput,
} from "@/lib/validation/handoff";

export interface HandoffRow {
  id: string;
  conversation_id: string;
  reason_code: string;
  reason: string;
  summary: string;
  status: "open" | "in_progress" | "resolved";
  created_at: string;
  updated_at: string;
  resolved_at: string | null;
}

export interface CreateHandoffResult {
  handoffId: string;
  conversationId: string;
  conversationStatus: "handed_off";
  reasonCode: string;
  status: "open";
  createdAt: string;
  confirmationMessage: string;
}

export async function createHandoffForConversation(
  conversationId: string,
  input: CreateHandoffInput,
): Promise<CreateHandoffResult> {
  const parsed = createHandoffInputSchema.parse(input);
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase.rpc("create_handoff_and_mark_conversation", {
    p_conversation_id: conversationId,
    p_reason_code: parsed.reasonCode,
    p_reason: parsed.reason,
    p_summary: parsed.summary,
    p_customer_name: parsed.customerName,
    p_customer_contact: parsed.customerContact,
  });

  if (error) {
    throw new Error(`createHandoffForConversation failed: ${error.message}`);
  }

  const row = Array.isArray(data) ? data[0] : data;
  if (!row) {
    throw new Error("createHandoffForConversation failed: no row returned");
  }

  return {
    handoffId: String(row.handoff_id),
    conversationId: String(row.conversation_id),
    conversationStatus: "handed_off",
    reasonCode: String(row.reason_code),
    status: "open",
    createdAt: String(row.created_at),
    confirmationMessage: HANDOFF_CONFIRMATION_MESSAGE,
  };
}

export async function getLatestHandoffForConversation(conversationId: string): Promise<HandoffRow | null> {
  const { data, error } = await getSupabaseAdmin()
    .from("handoffs")
    .select("*")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`getLatestHandoffForConversation failed: ${error.message}`);
  return (data as HandoffRow | null) ?? null;
}
