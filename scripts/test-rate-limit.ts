import { existsSync } from "node:fs";
import assert from "node:assert/strict";
import { createClient } from "@supabase/supabase-js";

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
  console.error("NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are required.");
  process.exit(1);
}

const db = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const trackedConversationIds = new Set<string>();

async function postChat(body: unknown, options: { ip?: string; cookie?: string } = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (options.ip) headers["X-Forwarded-For"] = options.ip;
  if (options.cookie) headers.Cookie = options.cookie;
  const res = await fetch(`${baseUrl}/api/chat`, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => null)) as Record<string, unknown> | null;
  return { status: res.status, headers: res.headers, json };
}

async function totals() {
  const { count: convCount, error: e1 } = await db
    .from("conversations")
    .select("*", { count: "exact", head: true });
  assert.ifError(e1);
  const { count: msgCount, error: e2 } = await db
    .from("messages")
    .select("*", { count: "exact", head: true });
  assert.ifError(e2);
  return { convCount: convCount ?? 0, msgCount: msgCount ?? 0 };
}

async function seedSyntheticUserMessages(
  conversationId: string,
  count: number,
  metadata: Record<string, unknown>,
  createdAt?: string,
) {
  const rows = Array.from({ length: count }, (_, i) => ({
    conversation_id: conversationId,
    role: "user" as const,
    content: `synthetic seed ${i}`,
    metadata,
    ...(createdAt ? { created_at: createdAt } : {}),
  }));
  const { error } = await db.from("messages").insert(rows);
  assert.ifError(error);
}

async function run() {
  const { parseChatRequest } = await import("../src/lib/validation/chat");
  const { getChatLimitEnv } = await import("../src/lib/env");
  const {
    checkClientRateLimit,
    checkConversationRateLimit,
    extractClientIp,
    hashClientIp,
  } = await import("../src/lib/services/rate-limit-service");
  const { createConversation } = await import("../src/lib/services/conversation-service");
  const { buildConversationCookie } = await import("../src/lib/auth/conversation-cookie");

  const defaultLimits = getChatLimitEnv();
  assert.equal(defaultLimits.CHAT_MAX_MESSAGE_LENGTH, 2000);
  assert.equal(defaultLimits.CHAT_RATE_LIMIT_IP_MAX, 40);
  assert.equal(defaultLimits.CHAT_RATE_LIMIT_CONVERSATION_MAX, 20);
  assert.equal(defaultLimits.CHAT_RATE_LIMIT_WINDOW_MINUTES, 10);

  // 1) Unit checks: schema length boundaries, env overrides, IP extraction/hashing.
  assert.equal(parseChatRequest({ message: "a".repeat(2000) }, defaultLimits.CHAT_MAX_MESSAGE_LENGTH).success, true);
  assert.equal(parseChatRequest({ message: "a".repeat(2001) }, defaultLimits.CHAT_MAX_MESSAGE_LENGTH).success, false);
  assert.equal(parseChatRequest({ message: "   " }).success, false);

  process.env.CHAT_MAX_MESSAGE_LENGTH = "25";
  try {
    const overridden = getChatLimitEnv();
    assert.equal(overridden.CHAT_MAX_MESSAGE_LENGTH, 25);
    assert.equal(parseChatRequest({ message: "b".repeat(26) }, overridden.CHAT_MAX_MESSAGE_LENGTH).success, false);
    assert.equal(parseChatRequest({ message: "b".repeat(25) }, overridden.CHAT_MAX_MESSAGE_LENGTH).success, true);
  } finally {
    delete process.env.CHAT_MAX_MESSAGE_LENGTH;
  }

  assert.equal(
    extractClientIp(new Request("http://localhost/api/chat", { headers: { "X-Forwarded-For": "203.0.113.9, 10.0.0.1" } })),
    "203.0.113.9",
  );
  assert.equal(
    extractClientIp(new Request("http://localhost/api/chat", { headers: { "X-Real-IP": "198.51.100.7" } })),
    "198.51.100.7",
  );
  assert.equal(extractClientIp(new Request("http://localhost/api/chat")), "127.0.0.1");
  const h = hashClientIp("203.0.113.9");
  assert.equal(h, hashClientIp("203.0.113.9"));
  assert.ok(!h.includes("203.0.113.9"), "hash must not contain raw IP");
  assert.notEqual(hashClientIp("203.0.113.9"), hashClientIp("203.0.113.10"));
  console.log("PASS 1: unit checks (2000/2001 char boundaries, env overrides, IP hash/extraction).");

  // 2) HTTP length cap: 2001 chars -> 400 with no DB writes; exactly 2000 chars -> 200 saved.
  const ipLength = "203.0.113.10";
  const beforeLength = await totals();
  const tooLongRes = await postChat({ message: "x".repeat(2001) }, { ip: ipLength });
  assert.equal(tooLongRes.status, 400, `expected 400, got ${tooLongRes.status}`);
  assert.match(String(tooLongRes.json?.error), /2000 characters/);
  const afterTooLong = await totals();
  assert.deepEqual(afterTooLong, beforeLength, "oversized message must write nothing");

  const exactRes = await postChat({ message: "a".repeat(1990) }, { ip: ipLength });
  assert.equal(exactRes.status, 200, `expected 200, got ${exactRes.status}: ${JSON.stringify(exactRes.json)}`);
  const exactConvId = String(exactRes.json?.conversationId);
  trackedConversationIds.add(exactConvId);

  // Exactly 2000 chars (2000 'a' characters) on a fresh isolated IP -> 200 and saved intact.
  const ipExact2000 = "203.0.113.11";
  const exact2000 = await postChat({ message: "a".repeat(2000) }, { ip: ipExact2000 });
  assert.equal(exact2000.status, 200, `expected 200 for 2000 chars, got ${exact2000.status}`);
  const exact2000ConvId = String(exact2000.json?.conversationId);
  trackedConversationIds.add(exact2000ConvId);
  const { data: saved2000, error: sErr } = await db
    .from("messages")
    .select("content, metadata")
    .eq("conversation_id", exact2000ConvId)
    .eq("role", "user")
    .single();
  assert.ifError(sErr);
  assert.equal(saved2000.content.length, 2000);
  assert.equal(typeof (saved2000.metadata as Record<string, unknown>).client_hash, "string");
  assert.ok(!JSON.stringify(saved2000.metadata).includes(ipExact2000), "raw IP never stored in metadata");
  console.log("PASS 2: HTTP 2001-char rejected (400, 0 writes); 2000-char accepted and saved.");

  // 3) Per-client IP rate limit (40 / 10 min) aggregated across multiple conversations and blocking NEW conversations.
  const ipLimitIp = "203.0.113.20";
  const ipHash = hashClientIp(ipLimitIp);
  const ipConvIds: string[] = [];
  for (let i = 0; i < 4; i++) {
    const conv = await createConversation();
    trackedConversationIds.add(conv.id);
    ipConvIds.push(conv.id);
  }
  // 39 messages spread across 4 conversations -> still allowed (< 40).
  await seedSyntheticUserMessages(ipConvIds[0], 12, { client_hash: ipHash });
  await seedSyntheticUserMessages(ipConvIds[1], 10, { client_hash: ipHash });
  await seedSyntheticUserMessages(ipConvIds[2], 10, { client_hash: ipHash });
  await seedSyntheticUserMessages(ipConvIds[3], 7, { client_hash: ipHash });
  assert.deepEqual(await checkClientRateLimit(ipHash), { allowed: true }, "39 user msgs must be allowed");

  // 40th message -> now at IP limit.
  await seedSyntheticUserMessages(ipConvIds[0], 1, { client_hash: ipHash });
  const clientLimitCheck = await checkClientRateLimit(ipHash);
  assert.equal(clientLimitCheck.allowed, false);
  if (!clientLimitCheck.allowed) {
    assert.ok(clientLimitCheck.retryAfterSeconds >= 1 && clientLimitCheck.retryAfterSeconds <= 600);
  }

  const beforeIpBlock = await totals();
  // (a) New conversation request (no conversationId) -> 429 and NO orphan conversation created.
  const newConvBlocked = await postChat({ message: "new conversation spam attempt" }, { ip: ipLimitIp });
  assert.equal(newConvBlocked.status, 429, `expected 429, got ${newConvBlocked.status}`);
  assert.ok(Number(newConvBlocked.headers.get("retry-after")) > 0, "Retry-After header required");
  assert.ok(typeof newConvBlocked.json?.error === "string");

  // (b) Existing conversation with valid signed cookie -> also 429 because IP limit is hit.
  const cookie0 = buildConversationCookie(ipConvIds[0]);
  const existingConvBlocked = await postChat(
    { message: "existing conversation blocked by IP limit", conversationId: ipConvIds[0] },
    { ip: ipLimitIp, cookie: `${cookie0.name}=${cookie0.value}` },
  );
  assert.equal(existingConvBlocked.status, 429, `expected 429 on existing conv, got ${existingConvBlocked.status}`);
  assert.deepEqual(await totals(), beforeIpBlock, "429 responses must persist zero new rows");
  console.log("PASS 3: per-IP limit 40/10m aggregates across conversations, blocks new & existing (429 + Retry-After, 0 writes).");

  // 4) Per-conversation rate limit (20 / 10 min) independent of IP limit.
  const ipConvOnly = "203.0.113.30";
  const convOnly = await createConversation();
  trackedConversationIds.add(convOnly.id);
  await seedSyntheticUserMessages(convOnly.id, 19, {}); // no client_hash -> IP count stays 0
  assert.deepEqual(await checkConversationRateLimit(convOnly.id), { allowed: true }, "19 conv msgs must be allowed");

  await seedSyntheticUserMessages(convOnly.id, 1, {}); // 20th
  assert.equal((await checkConversationRateLimit(convOnly.id)).allowed, false);

  const beforeConvBlock = await totals();
  const cookieConv = buildConversationCookie(convOnly.id);
  const convBlocked = await postChat(
    { message: "21st message in conversation", conversationId: convOnly.id },
    { ip: ipConvOnly, cookie: `${cookieConv.name}=${cookieConv.value}` },
  );
  assert.equal(convBlocked.status, 429, `expected 429 for 21st conv message, got ${convBlocked.status}`);
  assert.deepEqual(await totals(), beforeConvBlock, "429 conversation limit must persist zero new rows");
  console.log("PASS 4: per-conversation limit 20/10m enforced (19 allowed, 21st blocked with 429, 0 writes).");

  // 5) Window expiry: 45 user messages OLDER than the 10-minute window must NOT count.
  const oldIp = "203.0.113.50";
  const oldHash = hashClientIp(oldIp);
  const oldConv = await createConversation();
  trackedConversationIds.add(oldConv.id);
  const twentyMinutesAgo = new Date(Date.now() - 20 * 60 * 1000).toISOString();
  await seedSyntheticUserMessages(oldConv.id, 45, { client_hash: oldHash }, twentyMinutesAgo);
  assert.deepEqual(await checkClientRateLimit(oldHash), { allowed: true }, "messages outside window must not count");
  console.log("PASS 5: sliding window expiry verified (old messages outside 10m do not count).");
}

run()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(async () => {
    const ids = [...trackedConversationIds];
    if (ids.length) {
      await db.from("conversations").delete().in("id", ids);
    }
    const after = await totals();
    console.log(`Cleanup done. Remaining conversations=${after.convCount}, messages=${after.msgCount}.`);
    process.exit(process.exitCode ?? 0);
  });
