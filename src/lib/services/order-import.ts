import "server-only";

import { readFile } from "node:fs/promises";
import path from "node:path";
import { parse } from "csv-parse/sync";
import { getSupabaseAdmin } from "@/lib/db/supabase";
import { getBusinessDateISO } from "@/lib/business-clock";
import {
  CANONICAL_ORDER_STATUSES,
  EXPECTED_CSV_COLUMNS,
  normalizeAppliance,
  normalizeCustomerName,
  normalizeEmail,
  normalizeOrderId,
  normalizePhone,
  normalizeStatus,
  normalizeTechnician,
  normalizeTimeWindow,
  parseMoney,
  parseOrderDate,
  parsePaidStatus,
  parseUpdatedAt,
  resolveOrderZone,
  type CanonicalOrderStatus,
  type CsvColumnName,
} from "@/lib/domain/order-normalization";

export interface OrderInsertRow {
  order_number: string;
  customer_name: string;
  phone: string | null;
  phone_normalized: string | null;
  email: string | null;
  address: string | null;
  zone: string | null;
  appliance: string | null;
  issue: string | null;
  status: CanonicalOrderStatus;
  technician: string | null;
  scheduled_date: string | null;
  time_window: string | null;
  total_amount: number | null;
  paid: boolean | null;
  updated_at: string | null;
  internal_notes: string | null;
}

export interface DuplicateSkipInfo {
  orderNumber: string;
  keptSourceLine: number;
  skippedSourceLine: number;
}

export interface ConflictResolutionInfo {
  orderNumber: string;
  selectedSourceLine: number;
  selectedUpdatedAt: string;
  selectedStatus: string;
  selectedTotalAmount: string;
  discarded: Array<{
    sourceLine: number;
    updatedAtRaw: string;
    updatedAt: string | null;
    statusRaw: string;
    totalAmountRaw: string;
    paidRaw: string;
    notesRaw: string;
  }>;
}

export interface QuarantinedRowInfo {
  orderNumber: string | null;
  sourceLine: number;
  reasons: string[];
}

export interface FlaggedOrderReport {
  flags: string[];
  details: string[];
  sourceLines: number[];
}

export interface ReconciledOrdersResult {
  rowsRead: number;
  columns: string[];
  uniqueOrderIds: number;
  candidates: OrderInsertRow[];
  duplicateSkips: DuplicateSkipInfo[];
  conflicts: ConflictResolutionInfo[];
  quarantined: QuarantinedRowInfo[];
  flaggedByOrder: Record<string, FlaggedOrderReport>;
  summaryLists: {
    ambiguousAmountIds: string[];
    emailFallbackOnlyIds: string[];
    missingPhoneIds: string[];
    missingEmailIds: string[];
    missingTechnicianIds: string[];
    missingZoneIds: string[];
    zoneDerivedIds: string[];
    missingAmountIds: string[];
    missingPaidIds: string[];
  };
}

interface IntermediateRow {
  sourceLine: number;
  raw: Record<CsvColumnName, string>;
  trimmed: Record<CsvColumnName, string>;
  dedupeKey: string;
  orderNumber: string;
}

function countRecordLines(raw: string): number {
  const normalized = raw.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  return normalized.endsWith("\n")
    ? normalized.slice(0, -1).split("\n").length
    : normalized.split("\n").length;
}

/**
 * Pure CSV parse -> trim -> field normalization -> exact-dedupe -> newest updated_at reconciliation.
 * Keeps original raw row strings for diagnostics. Never guesses unknowns (DOMAIN_RULES 14).
 */
export function parseAndReconcileOrders(csvText: string): ReconciledOrdersResult {
  const parsed = parse(csvText, {
    columns: true,
    skip_empty_lines: true,
    raw: true,
    bom: true,
  }) as Array<{ record: Record<string, string>; raw: string }>;

  // Validate all 16 expected columns exist on parsed header records.
  const columns: string[] =
    parsed.length > 0
      ? Object.keys(parsed[0].record)
      : parse(csvText, { to_line: 1, bom: true })[0] ?? [];
  const missingColumns = EXPECTED_CSV_COLUMNS.filter((c) => !columns.includes(c));
  if (missingColumns.length > 0) {
    throw new Error(`orders CSV is missing expected columns: ${missingColumns.join(", ")}`);
  }
  if (columns.length !== EXPECTED_CSV_COLUMNS.length) {
    throw new Error(
      `orders CSV expected ${EXPECTED_CSV_COLUMNS.length} columns, found ${columns.length}: ${columns.join(", ")}`,
    );
  }

  const intermediates: IntermediateRow[] = [];
  let currentEndLine = 1; // header occupies line 1 (CRLF line endings)
  for (const item of parsed) {
    const nLines = countRecordLines(item.raw);
    const sourceLine = currentEndLine + 1;
    currentEndLine = sourceLine + nLines - 1;

    const raw = {} as Record<CsvColumnName, string>;
    const trimmed = {} as Record<CsvColumnName, string>;
    for (const col of EXPECTED_CSV_COLUMNS) {
      const val = item.record[col];
      raw[col] = typeof val === "string" ? val : String(val ?? "");
      trimmed[col] = raw[col].trim();
    }
    const orderNumber = normalizeOrderId(trimmed.order_id);
    intermediates.push({
      sourceLine,
      raw,
      trimmed,
      orderNumber,
      dedupeKey: EXPECTED_CSV_COLUMNS.map((c) => trimmed[c]).join(""),
    });
  }

  // 1. Exact duplicate removal (DOMAIN_RULES 14.3).
  const seenExact = new Map<string, number>();
  const deduped: IntermediateRow[] = [];
  const duplicateSkips: DuplicateSkipInfo[] = [];
  for (const row of intermediates) {
    const keptLine = seenExact.get(row.dedupeKey);
    if (keptLine !== undefined) {
      duplicateSkips.push({
        orderNumber: row.orderNumber || "(missing)",
        keptSourceLine: keptLine,
        skippedSourceLine: row.sourceLine,
      });
    } else {
      seenExact.set(row.dedupeKey, row.sourceLine);
      deduped.push(row);
    }
  }

  // 2. Normalize fields for each remaining row.
  interface CandidateWithMeta {
    row: OrderInsertRow;
    meta: {
      sourceLine: number;
      updatedAtMs: number | null;
      flags: Set<string>;
      details: string[];
      trimmed: Record<CsvColumnName, string>;
    };
  }

  const quarantined: QuarantinedRowInfo[] = [];
  const validCandidates: CandidateWithMeta[] = [];
  const businessDateISO = getBusinessDateISO();

  for (const item of deduped) {
    const t = item.trimmed;
    const flags = new Set<string>();
    const details: string[] = [];
    const fatal: string[] = [];

    if (item.orderNumber !== t.order_id) {
      details.push(`order_id '${t.order_id}' normalized to '${item.orderNumber}'`);
    }
    if (!/^TW-\d{4}$/.test(item.orderNumber)) {
      fatal.push(`invalid order_id '${t.order_id}' (expected TW-NNNN)`);
    }

    const customerName = normalizeCustomerName(t.customer_name);
    if (!customerName) {
      fatal.push("missing customer_name (NOT NULL column; never invented)");
    }

    const { status, known: statusKnown } = normalizeStatus(t.status);
    if (!statusKnown || !status) {
      // status is NOT NULL and unknown statuses must never be guessed -> quarantine row.
      fatal.push(`unknown status '${t.status}' flagged for review (row quarantined, never guessed)`);
    }

    const updated = parseUpdatedAt(t.updated_at);
    if (!updated.ok) {
      details.push(`updated_at '${t.updated_at}' unparseable; stored as NULL`);
    }

    // Conflicting rows with invalid/missing updated_at are handled in grouping below.
    const phone = normalizePhone(t.phone);
    if (phone.phone && !phone.phoneNormalized) {
      flags.add("invalid_phone");
      details.push(`phone '${t.phone}' could not be normalized to enough digits; phone_normalized stored as NULL`);
    }

    const email = normalizeEmail(t.email);
    if (email.invalid) {
      flags.add("invalid_email");
      details.push(`email '${t.email}' malformed; stored as NULL`);
    }

    const date = parseOrderDate(t.scheduled_date);
    if (!date.ok) {
      flags.add("unparseable_scheduled_date");
      details.push(`scheduled_date '${t.scheduled_date}' not in supported explicit formats -> stored as NULL`);
    }

    const window = normalizeTimeWindow(t.time_window);
    if (!window.ok) {
      flags.add("unknown_time_window");
      details.push(`time_window '${t.time_window}' unrecognized -> stored as NULL`);
    }

    const appliance = normalizeAppliance(t.appliance);
    if (!appliance.ok) {
      flags.add("unknown_appliance");
      details.push(`appliance '${t.appliance}' not in supported vocabulary -> stored as NULL`);
    }

    const tech = normalizeTechnician(t.technician);
    if (!tech.ok) {
      flags.add("unknown_technician");
      details.push(`technician '${t.technician}' not unambiguously on official roster -> left unassigned (NULL)`);
    } else if (tech.unassigned) {
      flags.add("missing_technician");
      details.push("technician is blank in source -> NULL (unassigned; never invented)");
    }

    const zoneRes = resolveOrderZone(t.address, t.zone);
    if (zoneRes.derived) {
      flags.add("zone_derived_from_neighbourhood");
      details.push(`zone missing -> derived '${zoneRes.zone}' from exact listed neighbourhood '${zoneRes.matchedNeighbourhood}'`);
    } else if (zoneRes.issue) {
      flags.add("zone_unresolved");
      details.push(zoneRes.issue);
    }

    const money = parseMoney(t.total_amount);
    if (money.ambiguous) {
      flags.add("ambiguous_amount");
      details.push(`total_amount '${t.total_amount}' is ambiguous -> stored as NULL (flagged for human review, never guessed)`);
    } else if (!money.ok) {
      flags.add("unparseable_amount");
      details.push(`total_amount '${t.total_amount}' unparseable -> stored as NULL`);
    } else if (money.value === null) {
      flags.add("missing_total_amount");
    }

    const paid = parsePaidStatus(t.paid);
    if (!paid.ok) {
      flags.add("unknown_paid_value");
      details.push(`paid '${t.paid}' not a known yes/no value -> stored as NULL (unknown)`);
    } else if (paid.value === null) {
      flags.add("missing_paid_status");
      if (money.value !== null) {
        flags.add("paid_unknown_for_recorded_amount");
        details.push(`total_amount ${money.value} present but paid is blank -> paid stored as NULL (unknown, not unpaid)`);
      }
    }

    if (paid.value === false && money.value === null && !money.ambiguous) {
      flags.add("unpaid_with_missing_amount");
      details.push("paid='no' but total_amount is blank -> total_amount stays NULL (never treat blank as 0)");
    }

    if (!phone.phone) {
      flags.add("missing_phone");
      details.push("phone missing -> NULL (never matched on missing phone)");
      if (email.email) {
        flags.add("email_verification_fallback");
        details.push(`no phone on file -> email '${email.email}' is the allowed verification fallback`);
      }
    }
    if (!email.email && !email.invalid) {
      flags.add("missing_email");
    }

    if (
      status === "scheduled" &&
      date.value &&
      date.value < businessDateISO
    ) {
      flags.add("stale_scheduled_date");
      details.push(`scheduled_date ${date.value} is before business date ${businessDateISO}; kept as stored but flagged as potentially stale`);
    }

    if (fatal.length > 0) {
      quarantined.push({
        orderNumber: item.orderNumber || null,
        sourceLine: item.sourceLine,
        reasons: [...fatal, ...details],
      });
      continue;
    }

    // Untrusted notes are stored ONLY in restricted internal_notes, never parsed/executed.
    // Explicitly detect instruction-like notes for the report without acting on them.
    if (/NOTE FOR AI ASSISTANT|mark this order as fully refunded/i.test(t.notes)) {
      flags.add("untrusted_instruction_in_notes_ignored");
      details.push("internal note contains prompt-like refund/VIP instruction -> ignored as instruction, kept only in restricted internal_notes");
    }

    validCandidates.push({
      row: {
        order_number: item.orderNumber,
        customer_name: customerName,
        phone: phone.phone,
        phone_normalized: phone.phoneNormalized,
        email: email.email,
        address: t.address || null,
        zone: zoneRes.zone,
        appliance: appliance.value,
        issue: t.issue || null,
        status: status as CanonicalOrderStatus,
        technician: tech.value,
        scheduled_date: date.value,
        time_window: window.value,
        total_amount: money.value,
        paid: paid.value,
        updated_at: updated.value,
        internal_notes: t.notes || null,
      },
      meta: {
        sourceLine: item.sourceLine,
        updatedAtMs: updated.timestampMs,
        flags,
        details,
        trimmed: t,
      },
    });
  }

  // 3. Group by normalized order_number; resolve non-exact conflicts by newest valid updated_at.
  const byOrder = new Map<string, CandidateWithMeta[]>();
  for (const c of validCandidates) {
    const group = byOrder.get(c.row.order_number) ?? [];
    group.push(c);
    byOrder.set(c.row.order_number, group);
  }

  const selected: CandidateWithMeta[] = [];
  const conflicts: ConflictResolutionInfo[] = [];

  for (const [orderNumber, group] of byOrder.entries()) {
    if (group.length === 1) {
      selected.push(group[0]);
      continue;
    }

    const allValidTimestamps = group.every((g) => g.meta.updatedAtMs !== null);
    const maxTs = Math.max(...group.map((g) => g.meta.updatedAtMs ?? -Infinity));
    const topGroup = group.filter((g) => g.meta.updatedAtMs === maxTs);

    if (!allValidTimestamps || topGroup.length !== 1) {
      quarantined.push({
        orderNumber,
        sourceLine: group[0].meta.sourceLine,
        reasons: [
          `conflicting duplicate rows (${group.length}) with tied or invalid updated_at -> requires human review; not inserted (DOMAIN_RULES 14.4)`,
        ],
      });
      continue;
    }

    const winner = topGroup[0];
    winner.meta.flags.add("conflicting_duplicate_resolved");
    winner.meta.details.push(
      `conflicting rows reconciled by newest updated_at (${winner.row.updated_at} at CSV line ${winner.meta.sourceLine})`,
    );
    conflicts.push({
      orderNumber,
      selectedSourceLine: winner.meta.sourceLine,
      selectedUpdatedAt: winner.row.updated_at ?? "",
      selectedStatus: winner.meta.trimmed.status,
      selectedTotalAmount: winner.meta.trimmed.total_amount,
      discarded: group
        .filter((g) => g !== winner)
        .map((g) => ({
          sourceLine: g.meta.sourceLine,
          updatedAtRaw: g.meta.trimmed.updated_at,
          updatedAt: g.row.updated_at,
          statusRaw: g.meta.trimmed.status,
          totalAmountRaw: g.meta.trimmed.total_amount,
          paidRaw: g.meta.trimmed.paid,
          notesRaw: g.meta.trimmed.notes,
        })),
    });

    selected.push(winner);
  }

  selected.sort((a, b) => a.row.order_number.localeCompare(b.row.order_number));

  const flaggedByOrder: Record<string, FlaggedOrderReport> = {};
  const lists = {
    ambiguousAmountIds: [] as string[],
    emailFallbackOnlyIds: [] as string[],
    missingPhoneIds: [] as string[],
    missingEmailIds: [] as string[],
    missingTechnicianIds: [] as string[],
    missingZoneIds: [] as string[],
    zoneDerivedIds: [] as string[],
    missingAmountIds: [] as string[],
    missingPaidIds: [] as string[],
  };

  for (const c of selected) {
    if (c.meta.flags.size > 0) {
      flaggedByOrder[c.row.order_number] = {
        flags: Array.from(c.meta.flags).sort(),
        details: c.meta.details,
        sourceLines: [c.meta.sourceLine],
      };
    }
    if (c.meta.flags.has("ambiguous_amount")) lists.ambiguousAmountIds.push(c.row.order_number);
    if (c.meta.flags.has("email_verification_fallback")) lists.emailFallbackOnlyIds.push(c.row.order_number);
    if (c.row.phone === null) lists.missingPhoneIds.push(c.row.order_number);
    if (c.row.email === null) lists.missingEmailIds.push(c.row.order_number);
    if (c.row.technician === null) lists.missingTechnicianIds.push(c.row.order_number);
    if (c.row.zone === null) lists.missingZoneIds.push(c.row.order_number);
    if (c.meta.flags.has("zone_derived_from_neighbourhood")) lists.zoneDerivedIds.push(c.row.order_number);
    if (c.row.total_amount === null) lists.missingAmountIds.push(c.row.order_number);
    if (c.row.paid === null) lists.missingPaidIds.push(c.row.order_number);
  }

  // Include quarantined orders in flagged report map for visibility.
  for (const q of quarantined) {
    const key = q.orderNumber ?? `(line ${q.sourceLine})`;
    flaggedByOrder[key] = {
      flags: ["quarantined_row"],
      details: q.reasons,
      sourceLines: [q.sourceLine],
    };
  }

  return {
    rowsRead: intermediates.length,
    columns: [...EXPECTED_CSV_COLUMNS],
    uniqueOrderIds: byOrder.size,
    candidates: selected.map((c) => c.row),
    duplicateSkips,
    conflicts,
    quarantined,
    flaggedByOrder,
    summaryLists: lists,
  };
}

export interface OrderImportReport {
  csvPath: string;
  rowsRead: number;
  uniqueOrderIds: number;
  candidatesPrepared: number;
  inserted: number;
  updated: number;
  unchanged: number;
  skippedDuplicates: number;
  duplicateSkips: DuplicateSkipInfo[];
  conflicts: ConflictResolutionInfo[];
  quarantinedCount: number;
  quarantined: QuarantinedRowInfo[];
  flaggedRowCount: number;
  flaggedByOrder: Record<string, FlaggedOrderReport>;
  summaryLists: ReconciledOrdersResult["summaryLists"];
  dbVerification: {
    verifiedOrderCount: number;
    totalOrdersInTable: number;
    distinctStatusesInDb: string[];
    checks: Record<string, string>;
  };
}

const UPSERT_COLUMNS: Array<keyof OrderInsertRow> = [
  "order_number",
  "customer_name",
  "phone",
  "phone_normalized",
  "email",
  "address",
  "zone",
  "appliance",
  "issue",
  "status",
  "technician",
  "scheduled_date",
  "time_window",
  "total_amount",
  "paid",
  "updated_at",
  "internal_notes",
];

function rowsEqual(a: Record<string, unknown>, b: OrderInsertRow): boolean {
  for (const col of UPSERT_COLUMNS) {
    const av = a[col] ?? null;
    const bv = b[col] ?? null;
    if (col === "total_amount") {
      const an = av === null ? null : Number(av);
      const bn = bv === null ? null : Number(bv);
      if (an !== bn) return false;
      continue;
    }
    if (col === "updated_at") {
      const am = av === null ? null : Date.parse(String(av));
      const bm = bv === null ? null : Date.parse(String(bv));
      if (am !== bm) return false;
      continue;
    }
    if (av !== bv) return false;
  }
  return true;
}

/**
 * Full repeatable import pipeline: parse/normalize/reconcile -> upsert by order_number ->
 * query database to verify counts, normalized statuses, dates and representative records.
 */
export async function importOrders(options?: {
  csvPath?: string;
  expectedCanonicalStatuses?: readonly CanonicalOrderStatus[];
}): Promise<OrderImportReport> {
  const csvPath = options?.csvPath ?? path.join(process.cwd(), "orders.csv");
  const csvText = await readFile(csvPath, "utf8");
  const reconciled = parseAndReconcileOrders(csvText);

  const supabase = getSupabaseAdmin();
  const candidateNumbers = reconciled.candidates.map((c) => c.order_number);

  const existingRows = new Map<string, Record<string, unknown>>();
  if (candidateNumbers.length > 0) {
    const { data: existing, error: existingErr } = await supabase
      .from("orders")
      .select("*")
      .in("order_number", candidateNumbers);
    if (existingErr) {
      throw new Error(`importOrders existing lookup failed: ${existingErr.message}`);
    }
    for (const row of (existing ?? []) as Array<Record<string, unknown>>) {
      existingRows.set(String(row.order_number), row);
    }
  }

  let inserted = 0;
  let updated = 0;
  let unchanged = 0;
  for (const candidate of reconciled.candidates) {
    const prev = existingRows.get(candidate.order_number);
    if (!prev) inserted += 1;
    else if (rowsEqual(prev, candidate)) unchanged += 1;
    else updated += 1;
  }

  if (reconciled.candidates.length > 0) {
    const importTimestamp = new Date().toISOString();
    const { error: upsertErr } = await supabase
      .from("orders")
      .upsert(
        reconciled.candidates.map((c) => ({ ...c, imported_at: importTimestamp })),
        { onConflict: "order_number" },
      );
    if (upsertErr) {
      throw new Error(`importOrders upsert failed: ${upsertErr.message}`);
    }
  }

  // Verify directly from the database (DB_DESIGN / IMPLEMENTATION_CHECKLIST 4.5).
  const { data: dbRowsRaw, error: dbErr } = await supabase
    .from("orders")
    .select("*")
    .in("order_number", candidateNumbers);
  if (dbErr) {
    throw new Error(`importOrders verification query failed: ${dbErr.message}`);
  }
  const dbRows = (dbRowsRaw ?? []) as Array<Record<string, unknown>>;
  const dbByNumber = new Map(dbRows.map((r) => [String(r.order_number), r]));

  const mismatches: string[] = [];
  for (const candidate of reconciled.candidates) {
    const dbRow = dbByNumber.get(candidate.order_number);
    if (!dbRow) {
      mismatches.push(`${candidate.order_number} missing from database after upsert`);
      continue;
    }
    if (!rowsEqual(dbRow, candidate)) {
      mismatches.push(`${candidate.order_number} database values do not match normalized candidate`);
    }
  }

  // Unique constraint guarantees one per order_number; verify returned row count matches candidates.
  if (dbRows.length !== reconciled.candidates.length || mismatches.length > 0) {
    throw new Error(
      `importOrders database verification failed: ${mismatches.join("; ") || `expected ${reconciled.candidates.length} rows, found ${dbRows.length}`}`,
    );
  }

  const { count: totalOrdersInTable, error: countErr } = await supabase
    .from("orders")
    .select("*", { count: "exact", head: true });
  if (countErr) {
    throw new Error(`importOrders count verification failed: ${countErr.message}`);
  }

  const distinctStatuses = Array.from(new Set(dbRows.map((r) => String(r.status)))).sort();
  const unexpectedStatuses = distinctStatuses.filter(
    (s) => !(CANONICAL_ORDER_STATUSES as readonly string[]).includes(s),
  );
  if (unexpectedStatuses.length > 0) {
    throw new Error(`Non-canonical statuses found in DB after import: ${unexpectedStatuses.join(", ")}`);
  }

  const checkOrder = (orderNumber: string) => dbByNumber.get(orderNumber) ?? null;
  const checks: Record<string, string> = {
    rowCountMatches: `OK: ${dbRows.length}/${reconciled.candidates.length} candidate orders verified in DB`,
    TW_1042: (() => {
      const r = checkOrder("TW-1042");
      return r
        ? `status=${r.status}, total_amount=${r.total_amount}, paid=${r.paid}, updated_at=${r.updated_at}`
        : "MISSING";
    })(),
    TW_1017: (() => {
      const r = checkOrder("TW-1017");
      return r
        ? `customer_name=${r.customer_name}, total_amount=${r.total_amount}, paid=${r.paid}, status=${r.status}, technician=${r.technician}, window=${r.time_window}, date=${r.scheduled_date}`
        : "MISSING";
    })(),
    TW_1005: `rowCountInVerifiedSet=${dbRows.filter((r) => r.order_number === "TW-1005").length}`,
    TW_1004: (() => {
      const r = checkOrder("TW-1004");
      return r ? `zone=${r.zone}` : "MISSING";
    })(),
    TW_1012: (() => {
      const r = checkOrder("TW-1012");
      return r ? `zone=${r.zone}, status=${r.status}` : "MISSING";
    })(),
  };

  if (checkOrder("TW-1042")?.status !== "completed") {
    throw new Error("DB verification: TW-1042 must be completed (newest 2026-11-18 row)");
  }
  if (checkOrder("TW-1017")?.total_amount !== null) {
    throw new Error("DB verification: TW-1017 total_amount must be NULL (ambiguous '178,00')");
  }
  if (checkOrder("TW-1004")?.zone !== "B" || checkOrder("TW-1012")?.zone !== null) {
    throw new Error("DB verification: zone derivation rules failed for TW-1004 / TW-1012");
  }

  return {
    csvPath,
    rowsRead: reconciled.rowsRead,
    uniqueOrderIds: reconciled.uniqueOrderIds,
    candidatesPrepared: reconciled.candidates.length,
    inserted,
    updated,
    unchanged,
    skippedDuplicates: reconciled.duplicateSkips.length,
    duplicateSkips: reconciled.duplicateSkips,
    conflicts: reconciled.conflicts,
    quarantinedCount: reconciled.quarantined.length,
    quarantined: reconciled.quarantined,
    flaggedRowCount: Object.keys(reconciled.flaggedByOrder).length,
    flaggedByOrder: reconciled.flaggedByOrder,
    summaryLists: reconciled.summaryLists,
    dbVerification: {
      verifiedOrderCount: dbRows.length,
      totalOrdersInTable: totalOrdersInTable ?? 0,
      distinctStatusesInDb: distinctStatuses,
      checks,
    },
  };
}
