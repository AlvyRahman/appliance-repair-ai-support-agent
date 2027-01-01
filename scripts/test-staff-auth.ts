import assert from "node:assert/strict";

process.env.STAFF_LOGIN_PASSWORD = "test-staff-password-that-is-long-enough";
process.env.STAFF_SESSION_SECRET = "test-session-secret-with-at-least-thirty-two-characters";

async function main() {
  const {
    buildStaffSessionCookie,
    STAFF_SESSION_COOKIE_NAME,
    STAFF_SESSION_MAX_AGE_SECONDS,
    verifyStaffPassword,
    verifyStaffSession,
  } = await import("../src/lib/auth/staff-session");

  const now = 1_800_000_000_000;
  const cookie = buildStaffSessionCookie(now);
  assert.equal(cookie.name, STAFF_SESSION_COOKIE_NAME);
  assert.equal(cookie.options.httpOnly, true);
  assert.equal(cookie.options.sameSite, "strict");
  assert.equal(cookie.options.path, "/staff");
  assert.equal(cookie.options.maxAge, STAFF_SESSION_MAX_AGE_SECONDS);
  assert.equal(verifyStaffSession(cookie.value, now), true);
  assert.equal(verifyStaffSession(cookie.value, now + STAFF_SESSION_MAX_AGE_SECONDS * 1000), false);
  assert.equal(verifyStaffSession(`${cookie.value}x`, now), false);
  assert.equal(verifyStaffSession(undefined, now), false);
  console.log("PASS staff session cookie signature, expiry, and attributes");

  assert.equal(verifyStaffPassword("test-staff-password-that-is-long-enough"), true);
  assert.equal(verifyStaffPassword("incorrect-staff-password"), false);
  console.log("PASS staff password verification");
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
