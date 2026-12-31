import "server-only";

import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { getSupabaseServerEnv } from "@/lib/env";

const SERVER_CLIENT_OPTIONS = {
  auth: { persistSession: false, autoRefreshToken: false },
} as const;

let adminClient: SupabaseClient | null = null;

/** Server-only Supabase client using service_role (bypasses RLS). Never import from client code. */
export function getSupabaseAdmin(): SupabaseClient {
  if (!adminClient) {
    const { NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = getSupabaseServerEnv();
    adminClient = createClient(NEXT_PUBLIC_SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, SERVER_CLIENT_OPTIONS);
  }
  return adminClient;
}

/** Server-side client using the public anon key (subject to RLS). */
export function getSupabaseAnonServerClient(): SupabaseClient {
  const { NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY } = getSupabaseServerEnv();
  return createClient(NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_ANON_KEY, SERVER_CLIENT_OPTIONS);
}
