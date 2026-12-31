import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";
import { getConversationCookieEnv } from "@/lib/env";

/**
 * One signed httpOnly cookie per conversation: name carries the conversation UUID,
 * value carries `<uuid>.<HMAC-SHA256 base64url>`. Knowing a conversation UUID is not enough;
 * the caller must present a valid signature minted by this server (ARCHITECTURE 11, IMPLEMENTATION 7.3).
 */
export const CONVERSATION_COOKIE_PREFIX = "tidewell_conversation_";
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 30; // 30 days
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function conversationCookieName(conversationId: string): string {
  return `${CONVERSATION_COOKIE_PREFIX}${conversationId}`;
}

function signConversationId(conversationId: string): string {
  const { CONVERSATION_COOKIE_SECRET } = getConversationCookieEnv();
  return createHmac("sha256", CONVERSATION_COOKIE_SECRET)
    .update(`tidewell-conversation:${conversationId}`)
    .digest("base64url");
}

export function createConversationCookieValue(conversationId: string): string {
  return `${conversationId}.${signConversationId(conversationId)}`;
}

export function verifyConversationCookie(
  cookieValue: string | undefined,
  conversationId: string,
): boolean {
  if (!cookieValue || !UUID_REGEX.test(conversationId)) return false;
  const expected = createConversationCookieValue(conversationId);
  if (expected.length !== cookieValue.length) return false;
  return timingSafeEqual(Buffer.from(expected, "utf8"), Buffer.from(cookieValue, "utf8"));
}

export function buildConversationCookie(conversationId: string) {
  return {
    name: conversationCookieName(conversationId),
    value: createConversationCookieValue(conversationId),
    options: {
      httpOnly: true,
      sameSite: "lax" as const,
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: COOKIE_MAX_AGE_SECONDS,
    },
  };
}
