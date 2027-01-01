import "server-only";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { STAFF_SESSION_COOKIE_NAME, verifyStaffSession } from "@/lib/auth/staff-session";

export async function requireStaffSession(): Promise<void> {
  const cookieStore = await cookies();
  if (!verifyStaffSession(cookieStore.get(STAFF_SESSION_COOKIE_NAME)?.value)) {
    redirect("/staff/login");
  }
}
