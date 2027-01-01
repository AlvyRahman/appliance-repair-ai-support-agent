import { existsSync } from "node:fs";
import assert from "node:assert/strict";

if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

async function main() {
  const { createClient } = await import("@supabase/supabase-js");
  const { createConversation, saveMessage } = await import("../src/lib/services/conversation-service");
  const { createHandoffForConversation, getLatestHandoffForConversation } = await import("../src/lib/services/handoff-service");
  const { buildSupportTools, createTurnCollector } = await import("../src/lib/ai/tools");
  const { createHandoffInputSchema, HANDOFF_REASON_CODES } = await import("../src/lib/validation/handoff");

  const db = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { persistSession: false, autoRefreshToken: false } });
  const created: string[] = [];

  try {
    // schema requires name + phone/email
    assert.throws(() => createHandoffInputSchema.parse({
      reasonCode: "refund_request",
      reason: "Customer asked for refund",
      summary: "Customer requested refund for TW-1042",
      customerName: "",
      customerContact: "555-010-1234",
    }));
    assert.throws(() => createHandoffInputSchema.parse({
      reasonCode: "refund_request",
      reason: "Customer asked for refund",
      summary: "Customer requested refund for TW-1042",
      customerName: "Alex",
      customerContact: "not-contact",
    }));
    const ok = createHandoffInputSchema.parse({
      reasonCode: "person_requested",
      reason: "Asked for human",
      summary: "Customer asked to speak with a person about scheduling.",
      customerName: "Alex Morgan",
      customerContact: "alex@example.com",
    });
    assert.equal(ok.customerName, "Alex Morgan");
    console.log("PASS handoff input validation (name + contact required)");

    // covers all required trigger reason codes
    const required = [
      "person_requested","technician_complaint","injury_or_damage","legal_or_press","unanswered_question",
      "upset_customer","refund_request","cancel_or_reschedule","data_request","care_signup","dunmore_ashby_warranty","safety_or_data_conflict",
    ];
    for (const code of required) assert((HANDOFF_REASON_CODES as readonly string[]).includes(code));
    console.log("PASS trigger reason codes present");

    // service creates handoff and marks conversation handed_off atomically
    const conv = await createConversation();
    created.push(conv.id);
    await saveMessage({ conversationId: conv.id, role: "user", content: "I want a refund", metadata: {} });
    const result = await createHandoffForConversation(conv.id, {
      reasonCode: "refund_request",
      reason: "Customer requested refund",
      summary: "Verified customer requested refund review for a completed order; office follow-up needed.",
      customerName: "Jordan Lee",
      customerContact: "(555) 010-8899",
    });
    assert.equal(result.conversationStatus, "handed_off");
    assert.equal(result.status, "open");
    assert.equal(result.reasonCode, "refund_request");
    assert.match(result.confirmationMessage, /1 business day/i);
    assert.match(result.confirmationMessage, /\(555\) 010-0100/);

    const { data: convRow } = await db.from("conversations").select("status,customer_name,customer_contact").eq("id", conv.id).single();
    assert.equal((convRow as Record<string, unknown>).status, "handed_off");
    assert.equal((convRow as Record<string, unknown>).customer_name, "Jordan Lee");
    assert.equal((convRow as Record<string, unknown>).customer_contact, "(555) 010-8899");
    const handoff = await getLatestHandoffForConversation(conv.id);
    assert.equal(handoff?.reason_code, "refund_request");
    assert.equal(handoff?.status, "open");
    assert.match(handoff?.summary ?? "", /refund review/);
    console.log("PASS atomic handoff creation + conversation marked handed_off");

    // tool execution
    const conv2 = await createConversation();
    created.push(conv2.id);
    await saveMessage({ conversationId: conv2.id, role: "user", content: "Need human", metadata: {} });
    const collector = createTurnCollector(null);
    const tools = buildSupportTools({ conversationId: conv2.id, collector }) as unknown as { createHandoff: { execute: (input: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> } };
    const toolResult = await tools.createHandoff.execute({
      reasonCode: "person_requested",
      reason: "Customer asked for a person",
      summary: "Customer explicitly requested a human agent for assistance.",
      customerName: "Casey",
      customerContact: "casey@example.com",
    }, { toolCallId: "h1", messages: [] });
    assert.equal(toolResult.created, true);
    assert.equal(toolResult.conversationStatus, "handed_off");
    assert.match(String(toolResult.confirmationMessage), /1 business day/);
    assert.match(String(toolResult.confirmationMessage), /\(555\) 010-0100/);
    assert.equal(collector.toolResults.some((t) => t.name === "createHandoff" && t.outcome === "created"), true);
    const { data: conv2Row } = await db.from("conversations").select("status").eq("id", conv2.id).single();
    assert.equal((conv2Row as Record<string, unknown>).status, "handed_off");
    console.log("PASS createHandoff tool creates handoff and records outcome");

    // invalid conversation should fail without creating stray handoff
    const before = await db.from("handoffs").select("id", { count: "exact", head: true });
    await assert.rejects(() => createHandoffForConversation("00000000-0000-0000-0000-000000000000", {
      reasonCode: "data_request",
      reason: "Data request",
      summary: "Customer requested account data export.",
      customerName: "Test",
      customerContact: "test@example.com",
    }));
    const after = await db.from("handoffs").select("id", { count: "exact", head: true });
    assert.equal(after.count, before.count);
    console.log("PASS failed handoff leaves no stray row");

    console.log("All handoff tests passed.");
  } finally {
    for (const id of created) {
      await db.from("handoffs").delete().eq("conversation_id", id);
      await db.from("messages").delete().eq("conversation_id", id);
      await db.from("conversations").delete().eq("id", id);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
