import "server-only";

import { createHmac } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/db/supabase";
import { getChatLimitEnv, getConversationCookieSecret } from "@/lib/env";

export type RateLimitResult =
  | { allowed: true }
  | { allowed: false; retryAfterSeconds: number };

/**
 * Client IP extraction behind Vercel's proxy (x-forwarded-for), falling back to x-real-ip
 * and loopback for direct local requests.
 */
export function extractClientIp(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first.slice(0, 128);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 128);
  return "127.0.0.1";
}

/**
 * Keyed HMAC of the client IP so raw IP addresses are never written to message metadata.
 * Stored under `metadata.client_hash` on user messages so fixed-window counts are shared
 * across Vercel serverless instances (unlike per-process in-memory counters).
 */
export function hashClientIp(ip: string): string {
  return createHmac("sha256", getConversationCookieSecret())
    .update(`tidewell-rate-limit-ip:${ip.trim()}`)
    .digest("base64url");
}

function buildWindowQuery(
  windowStartIso: string,
  filters: { clientHash?: string; conversationId?: string },
  countOnly = false,
) {
  const messagesTable = getSupabaseAdmin().from("messages");
  let query = countOnly
    ? messagesTable.select("id", { count: "exact", head: true })
    : messagesTable.select("created_at");
  query = query.eq("role", "user").gte("created_at", windowStartIso);

  if (filters.clientHash !== undefined) {
    query = query.contains("metadata", { client_hash: filters.clientHash });
  }
  if (filters.conversationId !== undefined) {
    query = query.eq("conversation_id", filters.conversationId);
  }
  return query;
}

async function evaluateWindowLimit(
  limit: number,
  windowMinutes: number,
  filters: { clientHash?: string; conversationId?: string },
): Promise<RateLimitResult> {
  const windowMs = windowMinutes * 60 * 1000;
  const windowStartIso = new Date(Date.now() - windowMs).toISOString();

  const { count, error } = await buildWindowQuery(windowStartIso, filters, true);
  if (error) {
    throw new Error(`rate limit count failed: ${error.message}`);
  }

  if ((count ?? 0) < limit) {
    return { allowed: true };
  }

  const { data: oldest, error: oldestError } = await buildWindowQuery(windowStartIso, filters)
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle();
  if (oldestError) {
    throw new Error(`rate limit oldest lookup failed: ${oldestError.message}`);
  }

  const oldestMs = oldest?.created_at ? new Date(oldest.created_at).getTime() : Date.now();
  const retryAfterSeconds = Math.min(
    windowMinutes * 60,
    Math.max(1, Math.ceil((oldestMs + windowMs - Date.now()) / 1000)),
  );

  return { allowed: false, retryAfterSeconds };
}

/** Per-client rate limit across ALL conversations (catches new-conversation spam). */
export function checkClientRateLimit(clientHash: string): Promise<RateLimitResult> {
  const env = getChatLimitEnv();
  return evaluateWindowLimit(
    env.CHAT_RATE_LIMIT_IP_MAX,
    env.CHAT_RATE_LIMIT_WINDOW_MINUTES,
    { clientHash },
  );
}

/** Per-conversation rate limit (additional layer once conversation access is authorized). */
export function checkConversationRateLimit(conversationId: string): Promise<RateLimitResult> {
  const env = getChatLimitEnv();
  return evaluateWindowLimit(
    env.CHAT_RATE_LIMIT_CONVERSATION_MAX,
    env.CHAT_RATE_LIMIT_WINDOW_MINUTES,
    { conversationId },
  );
}
