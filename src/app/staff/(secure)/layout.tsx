import type { ReactNode } from "react";
import { requireStaffSession } from "@/lib/auth/require-staff-session";
import { StaffShell } from "@/components/staff/staff-shell";

export const runtime = "nodejs";

export default async function ProtectedStaffLayout({ children }: { children: ReactNode }) {
  await requireStaffSession();
  return <StaffShell>{children}</StaffShell>;
}
