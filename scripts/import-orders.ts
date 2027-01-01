import { existsSync } from "node:fs";
import path from "node:path";

// Load .env.local without overriding variables already set on the command line.
if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

async function main() {
  const { importOrders } = await import("../src/lib/services/order-import");
  const csvPath = process.argv[2] ? path.resolve(process.argv[2]) : undefined;
  const report = await importOrders({ csvPath });

  console.log("=== Tidewell Orders Import Report ===");
  console.log(`Source CSV:               ${report.csvPath}`);
  console.log(`Rows read:                ${report.rowsRead}`);
  console.log(`Unique order IDs:         ${report.uniqueOrderIds}`);
  console.log(`Normalized candidates:    ${report.candidatesPrepared}`);
  console.log(`Inserted (new):           ${report.inserted}`);
  console.log(`Updated (changed):        ${report.updated}`);
  console.log(`Unchanged (repeat run):   ${report.unchanged}`);
  console.log(`Skipped exact duplicates: ${report.skippedDuplicates}`);
  console.log(`Quarantined rows:         ${report.quarantinedCount}`);
  console.log(`Flagged orders (total):   ${report.flaggedRowCount}`);

  console.log("\n--- Duplicate rows skipped ---");
  for (const d of report.duplicateSkips) {
    console.log(`  ${d.orderNumber}: skipped CSV line ${d.skippedSourceLine} (exact duplicate of line ${d.keptSourceLine})`);
  }

  console.log("\n--- Conflicting rows resolved (newest updated_at) ---");
  for (const c of report.conflicts) {
    console.log(
      `  ${c.orderNumber}: kept line ${c.selectedSourceLine} (status='${c.selectedStatus}', amount='${c.selectedTotalAmount}', updated_at=${c.selectedUpdatedAt})`,
    );
    for (const d of c.discarded) {
      console.log(
        `     discarded line ${d.sourceLine} (status='${d.statusRaw}', amount='${d.totalAmountRaw || "(blank)"}', paid='${d.paidRaw}', updated_at='${d.updatedAtRaw}') [preserved in audit report only]`,
      );
    }
  }

  if (report.quarantined.length > 0) {
    console.log("\n--- Quarantined rows (not inserted) ---");
    for (const q of report.quarantined) {
      console.log(`  ${q.orderNumber ?? "(no id)"} (CSV line ${q.sourceLine}): ${q.reasons.join("; ")}`);
    }
  }

  console.log("\n--- Special review lists ---");
  const s = report.summaryLists;
  console.log(`  Ambiguous amount (NULL, flagged):     ${s.ambiguousAmountIds.join(", ") || "none"}`);
  console.log(`  Email-fallback-only (no phone):       ${s.emailFallbackOnlyIds.join(", ") || "none"}`);
  console.log(`  Missing zone (NULL, flagged):         ${s.missingZoneIds.join(", ") || "none"}`);
  console.log(`  Zone derived from neighbourhood:      ${s.zoneDerivedIds.join(", ") || "none"}`);
  console.log(`  Unassigned technician (NULL):         ${s.missingTechnicianIds.join(", ") || "none"}`);
  console.log(`  Missing total_amount (NULL, count):   ${s.missingAmountIds.length}`);
  console.log(`  Missing paid (NULL, count):           ${s.missingPaidIds.length}`);
  console.log(`  Missing email (NULL, count):          ${s.missingEmailIds.length}`);

  console.log("\n--- Flagged order IDs and reasons ---");
  for (const [id, info] of Object.entries(report.flaggedByOrder)) {
    const nonRoutine = info.details.filter((d) => d.length > 0);
    console.log(`  ${id} [CSV line ${info.sourceLines.join(",")}] flags=${info.flags.join(",")}`);
    for (const detail of nonRoutine) {
      console.log(`      - ${detail}`);
    }
  }

  console.log("\n--- Database verification (queried back from Postgres) ---");
  console.log(`  Verified imported rows in DB: ${report.dbVerification.verifiedOrderCount}/${report.candidatesPrepared}`);
  console.log(`  Total rows in orders table:   ${report.dbVerification.totalOrdersInTable}`);
  console.log(`  Distinct canonical statuses:  ${report.dbVerification.distinctStatusesInDb.join(", ")}`);
  for (const [key, value] of Object.entries(report.dbVerification.checks)) {
    console.log(`  ${key}: ${value}`);
  }

  if (
    report.rowsRead !== 72 ||
    report.uniqueOrderIds !== 70 ||
    report.candidatesPrepared !== 70 ||
    report.dbVerification.verifiedOrderCount !== 70 ||
    report.dbVerification.totalOrdersInTable !== 70 ||
    report.skippedDuplicates !== 1
  ) {
    console.error("Import counts did not match expected orders.csv reconciliation totals.");
    process.exit(1);
  }
}

main().catch((err) => {
  console.error("Order import failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
