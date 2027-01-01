import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
if (!supabaseUrl || !serviceKey) throw new Error("Missing Supabase env for test");
const db = createClient(supabaseUrl, serviceKey, { auth: { persistSession: false, autoRefreshToken: false } });

async function main() {
  const { runChatTurn } = await import("../src/lib/services/chat-service");
  const { createConversation, saveMessage, getOrderVerificationMetadata } = await import("../src/lib/services/conversation-service");
  const { buildSupportTools, createTurnCollector } = await import("../src/lib/ai/tools");

  const created: string[] = [];
  try {
    // Safety short-circuit: model would throw if called.
    const convSafety = await createConversation();
    created.push(convSafety.id);
    const throwingModel = { specificationVersion: "v2", provider: "mock", modelId: "throw", supportedUrls: {}, doGenerate: async () => { throw new Error("model should not be called"); }, doStream: async () => { throw new Error("model should not be called"); } } as unknown as import("ai").LanguageModel;
    const gas = await runChatTurn({ conversationId: convSafety.id, message: "I smell gas in my kitchen", model: throwingModel });
    assert.match(gas.reply, /leave the building/i);
    assert.equal(gas.usedFallback, false);
    const { data: safetyMsgs } = await db.from("messages").select("role,content,metadata").eq("conversation_id", convSafety.id).order("id", { ascending: true });
    const rows = (safetyMsgs ?? []) as Array<Record<string, unknown>>;
    assert.equal(rows.length, 2);
    assert.equal(rows[1].role, "assistant");
    assert.match(String(rows[1].content), /does not repair gas appliances/i);
    assert.match(
      String((rows[1].metadata as Record<string, unknown>)?.pipeline_trace_id),
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
    console.log("PASS safety short-circuit bypasses model");

    // Tool direct execution: lookupOrder records verification state and hides secrets.
    const convLookup = await createConversation();
    created.push(convLookup.id);
    await saveMessage({ conversationId: convLookup.id, role: "user", content: "status please", metadata: {} });
    const collector = createTurnCollector(null);
    const tools = buildSupportTools({ conversationId: convLookup.id, collector }) as unknown as { lookupOrder: { execute: (input: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> }; searchKnowledgeBase: { execute: (input: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> } };
    const bad = await tools.lookupOrder.execute({ orderNumber: "TW-1042", phoneLast4: "0000" }, { toolCallId: "t1", messages: [] });
    assert.equal(bad.verified, false);
    assert.equal(bad.locked, false);
    assert.equal(collector.verificationState?.failedAttempts, 1);
    const bad2 = await tools.lookupOrder.execute({ orderNumber: "TW-1042", phoneLast4: "0000" }, { toolCallId: "t2", messages: [] });
    assert.equal(bad2.verified, false);
    const bad3 = await tools.lookupOrder.execute({ orderNumber: "TW-1042", phoneLast4: "0000" }, { toolCallId: "t3", messages: [] });
    assert.equal(bad3.verified, false);
    assert.equal(bad3.locked, true);
    assert.equal(collector.verificationState?.locked, true);
    // correct after lock still blocked
    const locked = await tools.lookupOrder.execute({ orderNumber: "TW-1042", phoneLast4: "4471" }, { toolCallId: "t4", messages: [] });
    assert.equal(locked.verified, false);
    assert.equal(locked.locked, true);
    // metadata state contains no secrets
    const metaJson = JSON.stringify(collector.verificationState);
    assert.equal(metaJson.includes("4471"), false);
    assert.equal(metaJson.includes("0000"), false);
    console.log("PASS lookupOrder tool enforces 3-strike lock and no-secret state");

    // Tool direct execution: searchKnowledgeBase returns evidence.
    const collector2 = createTurnCollector(null);
    const tools2 = buildSupportTools({ conversationId: convLookup.id, collector: collector2 }) as unknown as { lookupOrder: { execute: (input: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> }; searchKnowledgeBase: { execute: (input: Record<string, unknown>, ctx: unknown) => Promise<Record<string, unknown>> } };
    const kb = await tools2.searchKnowledgeBase.execute({ query: "What is the diagnostic fee?" }, { toolCallId: "t5", messages: [] });
    assert.equal(kb.status, "supported");
    assert(Array.isArray(kb.sources));
    assert(kb.sources.length > 0);
    assert.equal(collector2.evidenceStatus, "supported");
    assert(collector2.sources.length > 0);
    const none = await tools2.searchKnowledgeBase.execute({ query: "best pizza dough recipe" }, { toolCallId: "t6", messages: [] });
    assert.equal(none.status, "no_evidence");
    console.log("PASS searchKnowledgeBase tool returns supported/no_evidence");

    // Persisted metadata shape check: simulate what chat-service stores
    await db.from("messages").update({ metadata: { order_verification: collector.verificationState } }).eq("conversation_id", convLookup.id).eq("role", "user");
    const persisted = await getOrderVerificationMetadata(convLookup.id);
    assert.equal(persisted?.locked, true);
    assert.equal(persisted?.failedAttempts, 3);
    console.log("PASS verification metadata persists via message metadata");

  } finally {
    for (const id of created) {
      await db.from("messages").delete().eq("conversation_id", id);
      await db.from("conversations").delete().eq("id", id);
    }
  }
  console.log("All tool-loop/safety integration tests passed.");
}

main().catch((e) => { console.error(e); process.exit(1); });
