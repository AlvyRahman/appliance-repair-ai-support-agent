import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";
import { MockLanguageModelV4 } from "ai/test";

// Load .env.local without overriding variables already set on the command line.
if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

const baseUrl = (process.env.CHAT_TEST_BASE_URL || "http://127.0.0.1:3000").replace(/\/$/, "");
const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!supabaseUrl || !serviceKey) {
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required for DB verification.");
  process.exit(1);
}

const db = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const createdConversationIds: string[] = [];

function mockModel(replies: string[]) {
  let call = 0;
  const promptsSeen: unknown[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (opts) => {
      promptsSeen.push(opts.prompt);
      const text = replies[Math.min(call, replies.length - 1)];
      call += 1;
      return {
        content: [{ type: "text", text }],
        finishReason: "stop",
        usage: {
          inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
          outputTokens: { total: 5, text: 5, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
  return { model, promptsSeen, getCallCount: () => call };
}

async function postChat(body: unknown, cookieHeader?: string) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (cookieHeader) headers.Cookie = cookieHeader;
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
  const text = await res.text();
  let json: Record<string, unknown> | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    json = null;
  }
  return { status: res.status, json, raw: text, setCookies: res.headers.getSetCookie() };
}

async function run() {
  // Part A: real service pipeline + real generateText call with a mock model (no API key needed).
  {
    const { createConversation, getConversationTranscript } = await import(
      "../src/lib/services/conversation-service"
    );
    const { runChatTurn } = await import("../src/lib/services/chat-service");

    const conv = await createConversation();
    createdConversationIds.push(conv.id);
    assert.equal(conv.status, "open");

    const mock = mockModel(["First mock answer", "Second mock answer"]);
    const t1 = await runChatTurn({ conversationId: conv.id, message: "First question", model: mock.model });
    assert.equal(t1.usedFallback, false);
    assert.equal(t1.reply, "First mock answer");

    const t2 = await runChatTurn({ conversationId: conv.id, message: "Second question", model: mock.model });
    assert.equal(t2.reply, "Second mock answer");
    assert.equal(mock.getCallCount(), 2);
    assert.equal(mock.promptsSeen.length, 2);

    const transcript = await getConversationTranscript(conv.id);
    assert.deepEqual(
      transcript.map((m) => [m.role, m.content]),
      [
        ["user", "First question"],
        ["assistant", "First mock answer"],
        ["user", "Second question"],
        ["assistant", "Second mock answer"],
      ],
    );
    console.log("PASS Part A: runChatTurn saves user+assistant messages in order (mock model).");
  }

  // Part B: HTTP /api/chat validation + persistence against a running server.
  {
    assert.equal((await postChat({})).status, 400);
    assert.equal((await postChat({ message: "   " })).status, 400);
    assert.equal((await postChat({ message: "hi", conversationId: "bad-uuid" })).status, 400);
    assert.equal((await postChat("{broken json")).status, 400);

    const r1 = await postChat({ message: "HTTP first message" });
    assert.equal(r1.status, 200, `expected 200, got ${r1.status}: ${r1.raw}`);
    const convId = String(r1.json?.conversationId);
    const reply1 = String(r1.json?.message);
    assert.match(convId, /^[0-9a-f-]{36}$/);
    assert.ok(reply1.length > 0);
    createdConversationIds.push(convId);

    const { data: convRow, error: convErr } = await db
      .from("conversations")
      .select("*")
      .eq("id", convId)
      .single();
    assert.ifError(convErr);
    assert.ok(convRow.last_message_at, "last_message_at should be set");

    const r2 = await postChat({ message: "HTTP second message", conversationId: convId });
    assert.equal(r2.status, 200, `expected 200 on turn 2, got ${r2.status}: ${r2.raw}`);
    assert.equal(r2.json?.conversationId, convId);

    const { data: msgs, error: msgErr } = await db
      .from("messages")
      .select("role, content, created_at, id")
      .eq("conversation_id", convId)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    assert.ifError(msgErr);
    assert.equal(msgs?.length, 4, `expected 4 messages in DB, got ${msgs?.length}`);
    assert.equal(msgs?.[0].role, "user");
    assert.equal(msgs?.[0].content, "HTTP first message");
    assert.equal(msgs?.[1].role, "assistant");
    assert.equal(msgs?.[1].content, reply1);
    assert.equal(msgs?.[2].role, "user");
    assert.equal(msgs?.[2].content, "HTTP second message");
    assert.equal(msgs?.[3].role, "assistant");
    assert.equal(msgs?.[3].content, r2.json?.message);

    console.log("PASS Part B: /api/chat validates input, saves turns and preserves conversationId.");
  }
}

run()
  .then(async () => {
    if (createdConversationIds.length) {
      await db.from("conversations").delete().in("id", createdConversationIds);
    }
    console.log("All chat tests passed. Test conversations cleaned up.");
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    if (createdConversationIds.length) {
      await db.from("conversations").delete().in("id", createdConversationIds);
    }
    process.exit(1);
  });
