import { existsSync } from "node:fs";
import { createClient } from "@supabase/supabase-js";

// Load .env.local for missing variables only (never override vars passed on the command line).
if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY;
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY;

if (!url || !anonKey) {
  console.error(
    "Missing NEXT_PUBLIC_SUPABASE_URL or NEXT_PUBLIC_SUPABASE_ANON_KEY (set in environment or .env.local).",
  );
  process.exit(1);
}

const tables = [
  { name: "conversations", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { customer_name: "anon-probe" } },
  { name: "messages", pk: "id", filter: 0, patch: { content: "anon-probe" } },
  { name: "orders", pk: "id", filter: 0, patch: { internal_notes: "anon-probe" } },
  { name: "bookings", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { issue: "anon-probe" } },
  { name: "handoffs", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { summary: "anon-probe" } },
  { name: "knowledge_chunks", pk: "id", filter: 0, patch: { content: "anon-probe" } },
  { name: "service_areas", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { neighbourhood: "anon-probe" } },
  { name: "technicians", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { name: "anon-probe" } },
  { name: "technician_coverage", pk: "technician_id", filter: "00000000-0000-0000-0000-000000000000", patch: { appliance_type: "anon-probe" } },
  { name: "technician_availability", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { max_jobs: 999 } },
  { name: "service_closures", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { reason: "anon-probe" } },
  { name: "pricing_rules", pk: "id", filter: "00000000-0000-0000-0000-000000000000", patch: { description: "anon-probe" } },
  { name: "business_settings", pk: "key", filter: "anon-probe-key", patch: { description: "anon-probe" } },
] as const;

const anon = createClient(url, anonKey, {
  auth: { persistSession: false, autoRefreshToken: false },
});

const service =
  url && serviceRoleKey
    ? createClient(url, serviceRoleKey, {
        auth: { persistSession: false, autoRefreshToken: false },
      })
    : null;

function errorLabel(error: unknown): string {
  if (!error || typeof error !== "object") return String(error);
  const e = error as { code?: string; message?: string };
  if (e.code) return e.code;
  return JSON.stringify(error);
}

async function rowCount(table: string): Promise<number | null> {
  if (!service) return null;
  const { count, error } = await service.from(table).select("*", { count: "exact", head: true });
  if (error) throw new Error(`service_role count failed on ${table}: ${error.message}`);
  return count ?? 0;
}

async function main() {
  const failures: string[] = [];
  let checks = 0;

  // Positive control: service_role must still be able to read every table.
  if (service) {
    for (const { name } of tables) {
      checks += 1;
      const { error } = await service.from(name).select("*").limit(1);
      if (error) failures.push(`service_role read blocked on ${name}: ${errorLabel(error)}`);
    }
    console.log("service_role positive control:", failures.length === 0 ? "OK" : "FAILED");
  } else {
    console.log("SUPABASE_SERVICE_ROLE_KEY not set — running anon-only checks (row counts skipped).");
  }

  const beforeCounts: Record<string, number | null> = {};
  for (const { name } of tables) beforeCounts[name] = await rowCount(name);

  for (const { name, pk, filter, patch } of tables) {
    const results: Record<string, string> = {};

    checks += 1;
    const sel = await anon.from(name).select("*").limit(5);
    const selectSafe = sel.error !== null || (sel.data?.length ?? 0) === 0;
    results.select = selectSafe ? (sel.error ? errorLabel(sel.error) : "rls-empty") : "LEAKED_ROWS";
    if (!selectSafe) failures.push(`anon SELECT returned ${sel.data?.length} row(s) on ${name}`);

    checks += 1;
    const ins = await anon.from(name).insert({ ...patch });
    results.insert = ins.error ? errorLabel(ins.error) : "NO_ERROR";
    if (!ins.error) failures.push(`anon INSERT returned no error on ${name}`);

    checks += 1;
    const upd = await anon.from(name).update(patch).eq(pk, filter);
    results.update = upd.error ? errorLabel(upd.error) : "NO_ERROR";
    if (!upd.error) failures.push(`anon UPDATE returned no error on ${name}`);

    checks += 1;
    const del = await anon.from(name).delete().eq(pk, filter);
    results.delete = del.error ? errorLabel(del.error) : "NO_ERROR";
    if (!del.error) failures.push(`anon DELETE returned no error on ${name}`);

    const afterCount = await rowCount(name);
    if (beforeCounts[name] !== null && afterCount !== beforeCounts[name]) {
      failures.push(`row count changed on ${name}: ${beforeCounts[name]} -> ${afterCount}`);
    }

    console.log(
      `${name.padEnd(26)} select=${results.select.padEnd(10)} insert=${results.insert.padEnd(8)} update=${results.update.padEnd(8)} delete=${results.delete}`,
    );
  }

  // RPC checks: anon must not be able to execute service-only knowledge RPCs.
  {
    const dummyEmbedding = `[${Array(1536).fill(0).join(",")}]`;
    const rpcCases = [
      { fn: "search_knowledge_chunks", args: { query_embedding: dummyEmbedding, match_count: 3, min_similarity: 0.0 } },
      { fn: "replace_knowledge_chunks", args: { chunks: [] } },
      { fn: "create_handoff_and_mark_conversation", args: { p_conversation_id: "00000000-0000-0000-0000-000000000000", p_reason_code: "person_requested", p_reason: "test", p_summary: "test summary", p_customer_name: "Test", p_customer_contact: "test@example.com" } },
    ] as const;
    for (const c of rpcCases) {
      checks += 1;
      const { error } = await anon.rpc(c.fn, c.args);
      const denied = !!error && (error.code === "42501" || /permission denied|not allowed|execute/i.test(error.message || ""));
      console.log(`${`rpc:${c.fn}`.padEnd(26)} denied=${denied ? errorLabel(error) : "NO_ERROR"}`);
      if (!denied) failures.push(`anon RPC ${c.fn} was not denied (${errorLabel(error)})`);
    }
  }

  console.log(`\nChecks run: ${checks}. Failures: ${failures.length}.`);
  if (failures.length > 0) {
    for (const failure of failures) console.error(`  FAIL: ${failure}`);
    process.exit(1);
  }
  console.log("PASS: RLS + privileges block all anonymous reads and writes on every table and service-only RPCs.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
