import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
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
        content: [{ type: "text" as const, text }],
        finishReason: { unified: "stop" as const, raw: "stop" },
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

/** Minimal browser-like cookie jar keyed by cookie name. */
function createCookieJar() {
  const cookies = new Map<string, string>();
  return {
    storeFromSetCookies(setCookies: string[]) {
      for (const line of setCookies) {
        const firstPart = line.split(";")[0];
        const eq = firstPart.indexOf("=");
        if (eq <= 0) continue;
        cookies.set(firstPart.slice(0, eq).trim(), firstPart.slice(eq + 1).trim());
      }
    },
    header(excludeNames: string[] = []): string | undefined {
      const parts = Array.from(cookies.entries())
        .filter(([name]) => !excludeNames.includes(name))
        .map(([name, value]) => `${name}=${value}`);
      return parts.length ? parts.join("; ") : undefined;
    },
    get(name: string) {
      return cookies.get(name);
    },
  };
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

async function countMessages(conversationId: string): Promise<number> {
  const { count, error } = await db
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("conversation_id", conversationId);
  assert.ifError(error);
  return count ?? 0;
}

async function run() {
  // Part A1: service pipeline with mock model saves exact user + assistant text in order.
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
    console.log("PASS Part A1: runChatTurn saves user+assistant messages in order (mock model).");
  }

  // Part A2: pure cookie signing/verification unit checks.
  {
    const { buildConversationCookie, verifyConversationCookie, conversationCookieName } =
      await import("../src/lib/auth/conversation-cookie");
    const idA = crypto.randomUUID();
    const idB = crypto.randomUUID();
    const cookieA = buildConversationCookie(idA);

    assert.equal(cookieA.name, conversationCookieName(idA));
    assert.equal(cookieA.options.httpOnly, true);
    assert.equal(cookieA.options.sameSite, "lax");
    assert.equal(cookieA.options.path, "/");
    assert.equal(verifyConversationCookie(cookieA.value, idA), true);
    assert.equal(verifyConversationCookie(cookieA.value, idB), false, "cookie for A must not verify for B");
    assert.equal(verifyConversationCookie(cookieA.value.slice(0, -2) + "xx", idA), false, "tamper rejected");
    assert.equal(verifyConversationCookie(undefined, idA), false);
    assert.equal(verifyConversationCookie("garbage", idA), false);

    const forgedWrongSecret = `${idA}.${createHmac("sha256", "wrong-secret-wrong-secret-123456").update(`tidewell-conversation:${idA}`).digest("base64url")}`;
    assert.equal(verifyConversationCookie(forgedWrongSecret, idA), false, "wrong HMAC secret rejected");
    console.log("PASS Part A2: HMAC cookie unit checks.");
  }

  // Part B: HTTP /api/chat validation, persistence, and signed-cookie binding.
  {
    assert.equal((await postChat({})).status, 400);
    assert.equal((await postChat({ message: "   " })).status, 400);
    assert.equal((await postChat({ message: "hi", conversationId: "bad-uuid" })).status, 400);
    assert.equal((await postChat("{broken json")).status, 400);

    const { conversationCookieName } = await import("../src/lib/auth/conversation-cookie");

    // Client 1 starts conversation 1 (no conversationId -> server creates it and sets signed cookie).
    const jar1 = createCookieJar();
    const r1 = await postChat({ message: "HTTP first message" });
    assert.equal(r1.status, 200, `expected 200, got ${r1.status}: ${r1.raw}`);
    const conv1 = String(r1.json?.conversationId);
    const reply1 = String(r1.json?.message);
    createdConversationIds.push(conv1);

    assert.equal(r1.setCookies.length, 1, "expected exactly one Set-Cookie header");
    const setCookieLine = r1.setCookies[0];
    assert.ok(setCookieLine.startsWith(`${conversationCookieName(conv1)}=`), "cookie name bound to conversation");
    assert.match(setCookieLine, /HttpOnly/i, "cookie must be HttpOnly");
    assert.match(setCookieLine, /SameSite=Lax/i, "cookie must be SameSite=Lax");
    assert.match(setCookieLine, /Path=\//i, "cookie must have Path=/");
    assert.match(setCookieLine, /Max-Age=\d+/i, "cookie must have Max-Age");
    jar1.storeFromSetCookies(r1.setCookies);

    // Client 2 starts a separate conversation 2 with its own cookie jar.
    const jar2 = createCookieJar();
    const rOther = await postChat({ message: "Other client first message" });
    assert.equal(rOther.status, 200);
    const conv2 = String(rOther.json?.conversationId);
    createdConversationIds.push(conv2);
    jar2.storeFromSetCookies(rOther.setCookies);
    assert.notEqual(conv1, conv2);

    // Legitimate second turn on conversation 1 with valid cookie.
    const r2 = await postChat(
      { message: "HTTP second message", conversationId: conv1 },
      jar1.header(),
    );
    assert.equal(r2.status, 200, `expected 200 on turn 2, got ${r2.status}: ${r2.raw}`);
    assert.equal(r2.json?.conversationId, conv1);
    jar1.storeFromSetCookies(r2.setCookies);

    // Security rejections (all must return 403 and persist zero new messages).
    const countBefore = await countMessages(conv1);
    assert.equal(countBefore, 4);

    // 1) Valid conversationId, no cookie.
    assert.equal(
      (await postChat({ message: "steal without cookie", conversationId: conv1 })).status,
      403,
    );

    // 2) Valid conversationId, wrong/forged cookie value under the right cookie name.
    const rightName = conversationCookieName(conv1);
    assert.equal(
      (
        await postChat(
          { message: "steal with tampered cookie", conversationId: conv1 },
          `${rightName}=forged-value`,
        )
      ).status,
      403,
    );

    // 3) Signed cookie for conversation B replayed under conversation A's cookie name.
    const cookieBValue = jar2.get(conversationCookieName(conv2))!;
    assert.equal(
      (
        await postChat(
          { message: "replay B cookie for A", conversationId: conv1 },
          `${rightName}=${cookieBValue}`,
        )
      ).status,
      403,
    );

    // 4) Client 2 sends a valid cookie jar (only cookie for B) trying to post to conversation A.
    assert.equal(
      (
        await postChat(
          { message: "cross-client access", conversationId: conv1 },
          jar2.header(),
        )
      ).status,
      403,
    );

    // 5) Client 1 sends unknown random UUID not bound by any cookie -> rejected, not created.
    const unknownId = crypto.randomUUID();
    assert.equal(
      (await postChat({ message: "unknown conversation", conversationId: unknownId }, jar1.header())).status,
      403,
    );

    assert.equal(await countMessages(conv1), countBefore, "rejected requests must not write messages");
    assert.equal(await countMessages(conv2), 2, "rejected requests must not write to other conversation");

    // DB rows match what was returned to the legitimate client.
    const { data: msgs, error: msgErr } = await db
      .from("messages")
      .select("role, content")
      .eq("conversation_id", conv1)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true });
    assert.ifError(msgErr);
    assert.deepEqual(
      msgs?.map((m) => [m.role, m.content]),
      [
        ["user", "HTTP first message"],
        ["assistant", reply1],
        ["user", "HTTP second message"],
        ["assistant", r2.json?.message],
      ],
    );

    console.log("PASS Part B: HTTP chat persists messages and rejects unbound/foreign conversationIds (5 cases -> 403, 0 writes).");
  }
}

run()
  .then(async () => {
    if (createdConversationIds.length) {
      await db.from("conversations").delete().in("id", createdConversationIds);
    }
    console.log("All chat + cookie tests passed. Test conversations cleaned up.");
    process.exit(0);
  })
  .catch(async (err) => {
    console.error(err);
    if (createdConversationIds.length) {
      await db.from("conversations").delete().in("id", createdConversationIds);
    }
    process.exit(1);
  });
