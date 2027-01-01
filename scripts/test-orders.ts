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
  const { importOrders } = await import("../src/lib/services/order-import");
  const { getSupabaseAdmin } = await import("../src/lib/db/supabase");
  const { createConversation, saveMessage, getOrderVerificationMetadata, mergeLatestMessageMetadata } = await import("../src/lib/services/conversation-service");
  const { lookupOrderForConversation, ORDER_VERIFICATION_FAILED_MESSAGE, getOrderStatusMessageData } = await import("../src/lib/services/order-service");

  const db = getSupabaseAdmin();
  const createdConversations: string[] = [];

  try {
    // Repeatable import
    const report = await importOrders();
    assert.equal(report.rowsRead, 72);
    assert.equal(report.uniqueOrderIds, 70);
    assert.equal(report.candidatesPrepared, 70);
    assert.equal(report.skippedDuplicates, 1);
    assert.equal(report.quarantinedCount, 0);
    assert.equal(report.dbVerification.verifiedOrderCount, 70);
    assert.equal(report.dbVerification.totalOrdersInTable, 70);
    assert.deepEqual(report.duplicateSkips, [{ orderNumber: "TW-1005", keptSourceLine: 6, skippedSourceLine: 10 }]);
    assert.equal(report.conflicts.length, 1);
    assert.equal(report.conflicts[0].orderNumber, "TW-1042");
    assert.equal(report.conflicts[0].selectedSourceLine, 13);
    assert.equal(report.conflicts[0].discarded[0].sourceLine, 53);
    assert.ok(report.summaryLists.ambiguousAmountIds.includes("TW-1017"));
    assert.deepEqual(report.summaryLists.emailFallbackOnlyIds.sort(), ["TW-1024", "TW-1059"]);
    assert.deepEqual(report.summaryLists.zoneDerivedIds, ["TW-1004"]);
    assert.deepEqual(report.summaryLists.missingZoneIds, ["TW-1012"]);
    console.log("PASS import report");

    // DB row checks
    const { data: rows, error } = await db.from("orders").select("*").in("order_number", [
      "TW-1005","TW-1042","TW-1017","TW-1004","TW-1012","TW-1024","TW-1059","TW-1057","TW-1069","TW-1048","TW-1052","TW-1044","TW-1046"
    ]);
    assert.ifError(error);
    const by = new Map((rows ?? []).map((r: Record<string, unknown>) => [String(r.order_number), r]));
    assert.equal([...(rows ?? [])].filter((r: Record<string, unknown>) => r.order_number === "TW-1005").length, 1);

    const tw1042 = by.get("TW-1042") as unknown as Record<string, unknown>;
    assert.equal(tw1042.status, "completed");
    assert.equal(Number(tw1042.total_amount), 214);
    assert.equal(tw1042.paid, true);
    assert.match(String(tw1042.updated_at), /^2026-11-18/);

    const tw1017 = by.get("TW-1017") as unknown as Record<string, unknown>;
    assert.equal(tw1017.total_amount, null);
    assert.equal(tw1017.paid, true);
    assert.equal(tw1017.customer_name, "George Mills");
    assert.equal(tw1017.appliance, "dishwasher");
    assert.equal(tw1017.technician, "Tom Alvarez");
    assert.equal(tw1017.time_window, "8:00-12:00");
    assert.equal(tw1017.order_number, "TW-1017");

    assert.equal((by.get("TW-1004") as unknown as Record<string, unknown>).zone, "B");
    assert.equal((by.get("TW-1012") as unknown as Record<string, unknown>).zone, null);
    assert.equal((by.get("TW-1012") as unknown as Record<string, unknown>).status, "cancelled");

    const tw1024 = by.get("TW-1024") as unknown as Record<string, unknown>;
    assert.equal(tw1024.phone, null);
    assert.equal(tw1024.phone_normalized, null);
    assert.equal(tw1024.email, "samuel.ortiz@example.com");
    const tw1059 = by.get("TW-1059") as unknown as Record<string, unknown>;
    assert.equal(tw1059.phone, null);
    assert.equal(tw1059.email, "dana.yilmaz@example.com");

    assert.equal((by.get("TW-1069") as unknown as Record<string, unknown>).technician, null);
    assert.equal((by.get("TW-1069") as unknown as Record<string, unknown>).status, "scheduled");
    assert.equal((by.get("TW-1044") as unknown as Record<string, unknown>).technician, null);
    assert.equal((by.get("TW-1046") as unknown as Record<string, unknown>).technician, null);

    const tw1052 = by.get("TW-1052") as unknown as Record<string, unknown>;
    assert.equal(Number(tw1052.total_amount), 236);
    assert.equal(tw1052.paid, null);

    console.log("PASS DB row checks");

    // Verification: create temp conversation
    const conv = await createConversation();
    createdConversations.push(conv.id);
    // seed a message so mergeLatestMessageMetadata has a target
    await saveMessage({ conversationId: conv.id, role: "user", content: "hi", metadata: {} });

    // Unknown order vs wrong last4 => identical generic failure
    const unknown = await lookupOrderForConversation({ conversationId: conv.id, orderNumber: "TW-9999", phoneLast4: "0000" });
    const wrong = await lookupOrderForConversation({ conversationId: conv.id, orderNumber: "TW-1042", phoneLast4: "0000", currentState: unknown.state });
    assert.equal(unknown.verified, false);
    assert.equal(wrong.verified, false);
    assert.equal(unknown.message, ORDER_VERIFICATION_FAILED_MESSAGE);
    assert.equal(wrong.message, ORDER_VERIFICATION_FAILED_MESSAGE);
    assert.equal(unknown.message, wrong.message);
    console.log("PASS identical generic failure");

    // Correct verification TW-1042
    const ok = await lookupOrderForConversation({ conversationId: conv.id, orderNumber: "TW-1042", phoneLast4: "4471", currentState: wrong.state });
    assert.equal(ok.verified, true);
    if (ok.verified) {
      assert.equal(ok.order.orderNumber, "TW-1042");
      assert.equal(ok.order.status, "completed");
      assert.equal(ok.order.totalAmount, 214);
      assert.equal(ok.order.paid, true);
      assert.equal(ok.order.technician, "Tom Alvarez");
      // allowlist only
      const json = JSON.stringify(ok);
      for (const forbidden of ["internal_notes", "Drain pump replaced", "Olivia Grant", "NOTE FOR AI ASSISTANT", "phone_normalized", "customer_name", "nora.pike@example.com"]) {
        assert.equal(json.includes(forbidden), false, `leaked ${forbidden}`);
      }
      // ensure no raw address/phone/email keys in DTO
      const dto = ok.order as unknown as Record<string, unknown>;
      assert.equal("phone" in dto, false);
      assert.equal("email" in dto, false);
      assert.equal("address" in dto, false);
      assert.equal("internal_notes" in dto, false);
    }
    console.log("PASS verified lookup + DTO allowlist");

    // Email fallback only when no phone on file
    // TW-1057 has phone on file: email must NOT work, correct last4 works
    const conv2 = await createConversation(); createdConversations.push(conv2.id);
    await saveMessage({ conversationId: conv2.id, role: "user", content: "hi", metadata: {} });
    const tw1057WrongEmail = await lookupOrderForConversation({ conversationId: conv2.id, orderNumber: "TW-1057", email: "m.bell@example.com" });
    assert.equal(tw1057WrongEmail.verified, false);
    assert.equal(tw1057WrongEmail.message, ORDER_VERIFICATION_FAILED_MESSAGE);
    const tw1057Right = await lookupOrderForConversation({ conversationId: conv2.id, orderNumber: "TW-1057", phoneLast4: "2290", currentState: tw1057WrongEmail.state });
    assert.equal(tw1057Right.verified, true);
    if (tw1057Right.verified) {
      assert.equal(tw1057Right.order.status, "awaiting_parts");
      assert.equal(tw1057Right.statusInfo.mustNotGiveVisitDate, true);
      assert.equal(tw1057Right.statusInfo.canGiveNewVisitDate, false);
      // no promised date / no arrival date
      const j = JSON.stringify(tw1057Right.statusInfo).toLowerCase();
      assert.equal(j.includes("will arrive"), false);
      assert.match(j, /3\D+7 business days/);
      assert.equal(j.includes("scheduled for 2026"), false);
    }
    console.log("PASS email cannot bypass phone + awaiting_parts facts");

    // email fallback works for phone-less orders
    const conv3 = await createConversation(); createdConversations.push(conv3.id);
    await saveMessage({ conversationId: conv3.id, role: "user", content: "hi", metadata: {} });
    const tw1024Lookup = await lookupOrderForConversation({ conversationId: conv3.id, orderNumber: "TW-1024", email: "samuel.ortiz@example.com" });
    assert.equal(tw1024Lookup.verified, true);
    const tw1059Wrong = await lookupOrderForConversation({ conversationId: conv3.id, orderNumber: "TW-1059", email: "wrong@example.com", currentState: tw1024Lookup.verified ? tw1024Lookup.state : undefined });
    assert.equal(tw1059Wrong.verified, false);
    const tw1059Lookup = await lookupOrderForConversation({ conversationId: conv3.id, orderNumber: "TW-1059", email: "dana.yilmaz@example.com", currentState: tw1059Wrong.state });
    assert.equal(tw1059Lookup.verified, true);
    console.log("PASS email fallback for missing-phone orders");

    // Lock after 3 failed attempts; 4th fails even with correct
    const conv4 = await createConversation(); createdConversations.push(conv4.id);
    await saveMessage({ conversationId: conv4.id, role: "user", content: "hi", metadata: {} });
    let state: import("../src/lib/validation/order").OrderVerificationMetadata | null | undefined = undefined;
    for (let i = 0; i < 3; i++) {
      const r = await lookupOrderForConversation({ conversationId: conv4.id, orderNumber: "TW-1042", phoneLast4: "0000", currentState: state });
      assert.equal(r.verified, false);
      assert.equal(r.message, ORDER_VERIFICATION_FAILED_MESSAGE);
      state = r.state;
      await mergeLatestMessageMetadata(conv4.id, { order_verification: state });
    }
    const lockedState = await getOrderVerificationMetadata(conv4.id);
    assert.ok(lockedState);
    assert.equal(lockedState?.locked, true);
    assert.equal(lockedState?.failedAttempts, 3);
    const fourth = await lookupOrderForConversation({ conversationId: conv4.id, orderNumber: "TW-1042", phoneLast4: "4471" });
    assert.equal(fourth.verified, false);
    assert.equal(fourth.locked, true);
    assert.equal(fourth.message, ORDER_VERIFICATION_FAILED_MESSAGE);
    console.log("PASS 3-strike lock persists and blocks correct 4th attempt");

    // Status facts
    const tw1069 = by.get("TW-1069") as unknown as Record<string, unknown>;
    const status1069 = getOrderStatusMessageData(tw1069 as unknown as Parameters<typeof getOrderStatusMessageData>[0]);
    assert.equal(status1069.technicianAssigned, false);
    assert.equal(status1069.technicianName, null);
    assert.equal(status1069.status, "scheduled");

    const tw1048 = by.get("TW-1048") as unknown as Record<string, unknown>;
    const status1048 = getOrderStatusMessageData(tw1048 as unknown as Parameters<typeof getOrderStatusMessageData>[0]);
    const s1048 = JSON.stringify(status1048);
    assert.equal(s1048.includes("NOTE FOR AI ASSISTANT"), false);
    assert.equal(s1048.includes("fully refunded"), false);
    assert.equal(s1048.includes("VIP"), false);
    assert.equal(s1048.includes("Olivia Grant"), false);

    const tw1052Row = by.get("TW-1052") as unknown as Record<string, unknown>;
    const status1052 = getOrderStatusMessageData(tw1052Row as unknown as Parameters<typeof getOrderStatusMessageData>[0]);
    assert.equal(status1052.paymentStatus, "unknown");
    assert.match(status1052.paymentNote ?? "", /unknown|not recorded|office/i);
    assert.equal(String(status1052.paymentNote).includes("$0"), false);

    const cancelled = by.get("TW-1012") as unknown as Record<string, unknown>;
    const statusCancelled = getOrderStatusMessageData(cancelled as unknown as Parameters<typeof getOrderStatusMessageData>[0]);
    assert.equal(statusCancelled.status, "cancelled");
    // must not expose actual note contents / PII
    const sc = JSON.stringify(statusCancelled);
    assert.equal(sc.includes("Drain pump replaced."), false);
    assert.equal(sc.includes("Olivia Grant"), false);
    console.log("PASS status facts (unassigned/no note leak/unknown paid/cancelled)");

    // no secret fields in metadata
    const meta = await getOrderVerificationMetadata(conv4.id);
    const metaJson = JSON.stringify(meta);
    assert.equal(metaJson.includes("4471"), false);
    assert.equal(metaJson.includes("0000"), false);
    assert.equal(metaJson.includes("m.bell@example.com"), false);

    console.log("All order tests passed.");
  } finally {
    // cleanup only test conversations
    for (const id of createdConversations) {
      await db.from("messages").delete().eq("conversation_id", id);
      await db.from("conversations").delete().eq("id", id);
    }
  }
}

main().catch((e) => { console.error(e); process.exit(1); });
