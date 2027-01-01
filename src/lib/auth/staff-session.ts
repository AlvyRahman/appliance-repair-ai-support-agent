import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { getStaffEnv } from "@/lib/env";

export const STAFF_SESSION_COOKIE_NAME = "tidewell_staff_session";
export const STAFF_SESSION_MAX_AGE_SECONDS = 60 * 60 * 8;

function signExpiry(expiresAt: string): string {
  const { STAFF_SESSION_SECRET } = getStaffEnv();
  return createHmac("sha256", STAFF_SESSION_SECRET)
    .update(`tidewell-staff-session:${expiresAt}`)
    .digest("base64url");
}

export function buildStaffSessionCookie(now = Date.now()) {
  const expiresAt = String(Math.floor(now / 1000) + STAFF_SESSION_MAX_AGE_SECONDS);
  return {
    name: STAFF_SESSION_COOKIE_NAME,
    value: `${expiresAt}.${signExpiry(expiresAt)}`,
    options: {
      httpOnly: true,
      sameSite: "strict" as const,
      secure: process.env.NODE_ENV === "production",
      path: "/staff",
      maxAge: STAFF_SESSION_MAX_AGE_SECONDS,
    },
  };
}

export function verifyStaffSession(value: string | undefined, now = Date.now()): boolean {
  if (!value) return false;
  const [expiresAt, signature, extra] = value.split(".");
  if (extra !== undefined || !/^\d{10}$/.test(expiresAt) || !signature) return false;

  const expirySeconds = Number(expiresAt);
  const nowSeconds = Math.floor(now / 1000);
  if (
    !Number.isSafeInteger(expirySeconds) ||
    expirySeconds <= nowSeconds ||
    expirySeconds - nowSeconds > STAFF_SESSION_MAX_AGE_SECONDS
  ) {
    return false;
  }

  const expected = signExpiry(expiresAt);
  const suppliedBytes = Buffer.from(signature, "utf8");
  const expectedBytes = Buffer.from(expected, "utf8");
  return suppliedBytes.length === expectedBytes.length && timingSafeEqual(suppliedBytes, expectedBytes);
}

export function verifyStaffPassword(candidate: string): boolean {
  const { STAFF_LOGIN_PASSWORD } = getStaffEnv();
  const candidateHash = createHash("sha256").update(candidate, "utf8").digest();
  const expectedHash = createHash("sha256").update(STAFF_LOGIN_PASSWORD, "utf8").digest();
  return timingSafeEqual(candidateHash, expectedHash);
}
