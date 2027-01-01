import "server-only";

import { requireStaffSession } from "@/lib/auth/require-staff-session";
import { getSupabaseAdmin } from "@/lib/db/supabase";
import type { ConversationRow, MessageRow } from "@/lib/services/conversation-service";
import type { HandoffRow } from "@/lib/services/handoff-service";

export interface StaffBookingRow {
  id: string;
  conversation_id: string;
  customer_name: string;
  phone: string;
  address: string;
  neighbourhood: string;
  appliance: string;
  brand: string;
  issue: string;
  booking_date: string;
  time_window: string;
  status: string;
  created_at: string;
  technician_id: string;
  technicians: Array<{ name: string }> | null;
}

export async function listStaffConversations(): Promise<ConversationRow[]> {
  await requireStaffSession();
  const { data, error } = await getSupabaseAdmin()
    .from("conversations")
    .select("id,status,customer_name,customer_contact,created_at,updated_at,last_message_at")
    .order("last_message_at", { ascending: false, nullsFirst: false })
    .order("created_at", { ascending: false });

  if (error) throw new Error(`listStaffConversations failed: ${error.message}`);
  return (data ?? []) as ConversationRow[];
}

export async function getStaffConversationTranscript(
  conversationId: string,
): Promise<{ conversation: ConversationRow | null; messages: MessageRow[] }> {
  await requireStaffSession();
  const supabase = getSupabaseAdmin();
  const { data: conversation, error: conversationError } = await supabase
    .from("conversations")
    .select("id,status,customer_name,customer_contact,created_at,updated_at,last_message_at")
    .eq("id", conversationId)
    .maybeSingle();

  if (conversationError) {
    throw new Error(`getStaffConversationTranscript conversation failed: ${conversationError.message}`);
  }
  if (!conversation) return { conversation: null, messages: [] };

  const { data: messages, error: messagesError } = await supabase
    .from("messages")
    .select("id,conversation_id,role,content,metadata,created_at")
    .eq("conversation_id", conversationId)
    .order("created_at", { ascending: true })
    .order("id", { ascending: true });

  if (messagesError) {
    throw new Error(`getStaffConversationTranscript messages failed: ${messagesError.message}`);
  }
  return {
    conversation: conversation as ConversationRow,
    messages: (messages ?? []) as MessageRow[],
  };
}

export async function listStaffHandoffs(): Promise<HandoffRow[]> {
  await requireStaffSession();
  const { data, error } = await getSupabaseAdmin()
    .from("handoffs")
    .select("id,conversation_id,reason_code,reason,summary,status,created_at,updated_at,resolved_at")
    .order("created_at", { ascending: false });

  if (error) throw new Error(`listStaffHandoffs failed: ${error.message}`);
  return (data ?? []) as HandoffRow[];
}

export async function listStaffBookings(): Promise<StaffBookingRow[]> {
  await requireStaffSession();
  const { data, error } = await getSupabaseAdmin()
    .from("bookings")
    .select("id,conversation_id,customer_name,phone,address,neighbourhood,appliance,brand,issue,booking_date,time_window,status,created_at,technician_id,technicians(name)")
    .order("booking_date", { ascending: false })
    .order("time_window", { ascending: true });

  if (error) throw new Error(`listStaffBookings failed: ${error.message}`);
  return (data ?? []) as StaffBookingRow[];
}
