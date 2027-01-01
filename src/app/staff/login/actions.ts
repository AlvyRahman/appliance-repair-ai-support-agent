"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import {
  buildStaffSessionCookie,
  STAFF_SESSION_COOKIE_NAME,
  verifyStaffPassword,
} from "@/lib/auth/staff-session";
import { createTraceId, logPipelineEvent } from "@/lib/logging/structured-log";

export async function loginStaff(formData: FormData): Promise<void> {
  const traceId = createTraceId();
  const startedAt = Date.now();
  const password = formData.get("password");
  if (
    typeof password !== "string" ||
    password.length > 512 ||
    !verifyStaffPassword(password)
  ) {
    logPipelineEvent({
      traceId,
      stage: "staff_auth",
      outcome: "rejected",
      durationMs: Date.now() - startedAt,
      statusCode: 401,
    });
    redirect("/staff/login?error=1");
  }

  const cookie = buildStaffSessionCookie();
  const cookieStore = await cookies();
  cookieStore.set(cookie.name, cookie.value, cookie.options);
  logPipelineEvent({
    traceId,
    stage: "staff_auth",
    outcome: "authenticated",
    durationMs: Date.now() - startedAt,
    statusCode: 200,
  });
  redirect("/staff");
}

export async function logoutStaff(): Promise<void> {
  const traceId = createTraceId();
  const cookieStore = await cookies();
  cookieStore.set(STAFF_SESSION_COOKIE_NAME, "", {
    httpOnly: true,
    sameSite: "strict",
    secure: process.env.NODE_ENV === "production",
    path: "/staff",
    maxAge: 0,
  });
  logPipelineEvent({ traceId, stage: "staff_auth", outcome: "signed_out", statusCode: 200 });
  redirect("/staff/login");
}
