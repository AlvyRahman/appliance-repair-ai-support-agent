import assert from "node:assert/strict";
import {
  normalizeOrderId,
  normalizeCustomerName,
  normalizePhone,
  normalizePhoneLast4,
  lastFourOf,
  normalizeEmail,
  normalizeStatus,
  parseOrderDate,
  parseUpdatedAt,
  parseMoney,
  parsePaidStatus,
  normalizeTimeWindow,
  normalizeAppliance,
  normalizeTechnician,
  normalizeNeighbourhood,
  getZoneForNeighbourhood,
  resolveOrderZone,
} from "../src/lib/domain/order-normalization";

function test(name: string, fn: () => void) {
  try { fn(); console.log(`PASS ${name}`); }
  catch (e) { console.error(`FAIL ${name}`); throw e; }
}

test("order id trims+uppercases", () => {
  assert.equal(normalizeOrderId("  tw-1017 "), "TW-1017");
  assert.equal(normalizeOrderId("TW-1005"), "TW-1005");
});

test("name trims/collapses/title-cases", () => {
  assert.equal(normalizeCustomerName("  george  MILLS"), "George Mills");
  assert.equal(normalizeCustomerName("Olivia Grant"), "Olivia Grant");
});

test("phone normalization extracts digits and preserves display", () => {
  const a = normalizePhone("555-010-6158");
  assert.equal(a.phone, "555-010-6158");
  assert.equal(a.phoneNormalized, "5550106158");
  assert.equal(lastFourOf(a.phoneNormalized), "6158");
  const b = normalizePhone("(555) 010-4471");
  assert.equal(b.phoneNormalized, "5550104471");
  assert.equal(lastFourOf(b.phoneNormalized), "4471");
  const c = normalizePhone("+1 555 010 2290");
  assert.equal(c.phoneNormalized, "5550102290");
  assert.equal(lastFourOf(c.phoneNormalized), "2290");
  const d = normalizePhone("5550100962");
  assert.equal(d.phoneNormalized, "5550100962");
  const blank = normalizePhone("   ");
  assert.equal(blank.phone, null);
  assert.equal(blank.phoneNormalized, null);
});

test("phone last4 normalizer", () => {
  assert.equal(normalizePhoneLast4("4471"), "4471");
  assert.equal(normalizePhoneLast4(" 22 90 "), "2290");
  assert.equal(normalizePhoneLast4("229"), null);
  assert.equal(normalizePhoneLast4("abcd"), null);
  assert.equal(normalizePhoneLast4(undefined), null);
});

test("email normalization", () => {
  assert.deepEqual(normalizeEmail("  Samuel.Ortiz@Example.com "), { email: "samuel.ortiz@example.com", invalid: false });
  assert.deepEqual(normalizeEmail(""), { email: null, invalid: false });
  assert.deepEqual(normalizeEmail("not-an-email"), { email: null, invalid: true });
});

test("status mapping and unknowns", () => {
  for (const [raw, expected] of [["completed","completed"],["Completed","completed"],["DONE","completed"],["done","completed"],["scheduled","scheduled"],["Scheduled","scheduled"],["In-Progress","in_progress"],["in progress","in_progress"],["awaiting parts","awaiting_parts"],["canceled","cancelled"],["cancelled","cancelled"]] as const) {
    assert.deepEqual(normalizeStatus(raw), { status: expected, known: true }, raw);
  }
  assert.deepEqual(normalizeStatus("mystery"), { status: null, known: false });
  assert.deepEqual(normalizeStatus(""), { status: null, known: false });
});

test("date parsing explicit formats + real calendar validation", () => {
  assert.deepEqual(parseOrderDate("2026-11-18"), { value: "2026-11-18", ok: true });
  assert.deepEqual(parseOrderDate("09/03/2026"), { value: "2026-09-03", ok: true }); // US month-first
  assert.deepEqual(parseOrderDate("12/03/2026"), { value: "2026-12-03", ok: true });
  assert.deepEqual(parseOrderDate("2 Dec 2026"), { value: "2026-12-02", ok: true });
  assert.deepEqual(parseOrderDate("16 Oct 2026"), { value: "2026-10-16", ok: true });
  assert.deepEqual(parseOrderDate("Sep 14, 2026"), { value: "2026-09-14", ok: true });
  assert.deepEqual(parseOrderDate(""), { value: null, ok: true });
  assert.deepEqual(parseOrderDate("2026-02-30"), { value: null, ok: false });
  assert.deepEqual(parseOrderDate("13/40/2026"), { value: null, ok: false });
});

test("updated_at parsing to timestamptz", () => {
  const p = parseUpdatedAt("2026-11-18");
  assert.equal(p.ok, true);
  assert.equal(p.isoDate, "2026-11-18");
  assert.equal(p.value, "2026-11-18T00:00:00.000Z");
  assert.equal(parseUpdatedAt("").ok, false);
});

test("money parsing", () => {
  assert.deepEqual(parseMoney("214.00"), { value: 214, ambiguous: false, ok: true });
  assert.deepEqual(parseMoney("$388.00"), { value: 388, ambiguous: false, ok: true });
  assert.deepEqual(parseMoney("214"), { value: 214, ambiguous: false, ok: true });
  assert.deepEqual(parseMoney("178,00"), { value: null, ambiguous: true, ok: false });
  assert.deepEqual(parseMoney(""), { value: null, ambiguous: false, ok: true });
  assert.deepEqual(parseMoney("$1,234.50"), { value: 1234.5, ambiguous: false, ok: true });
});

test("paid parsing keeps blank as unknown", () => {
  assert.deepEqual(parsePaidStatus("yes"), { value: true, ok: true });
  assert.deepEqual(parsePaidStatus("Y"), { value: true, ok: true });
  assert.deepEqual(parsePaidStatus("TRUE"), { value: true, ok: true });
  assert.deepEqual(parsePaidStatus("no"), { value: false, ok: true });
  assert.deepEqual(parsePaidStatus(""), { value: null, ok: true });
  assert.deepEqual(parsePaidStatus("maybe"), { value: null, ok: false });
});

test("time window normalization", () => {
  assert.deepEqual(normalizeTimeWindow("8-12"), { value: "8:00-12:00", ok: true });
  assert.deepEqual(normalizeTimeWindow("8:00-12:00"), { value: "8:00-12:00", ok: true });
  assert.deepEqual(normalizeTimeWindow("12:00-16:00"), { value: "12:00-16:00", ok: true });
  assert.deepEqual(normalizeTimeWindow("16:00-19:00"), { value: "16:00-19:00", ok: true });
  assert.deepEqual(normalizeTimeWindow(""), { value: null, ok: true });
  assert.deepEqual(normalizeTimeWindow("9-5"), { value: null, ok: false });
});

test("appliance normalization", () => {
  assert.deepEqual(normalizeAppliance("Dishwasher"), { value: "dishwasher", ok: true });
  assert.deepEqual(normalizeAppliance("washing machine"), { value: "washing machine", ok: true });
  assert.deepEqual(normalizeAppliance(""), { value: null, ok: true });
  assert.deepEqual(normalizeAppliance("gas oven"), { value: null, ok: false });
});

test("technician roster + aliases only", () => {
  assert.deepEqual(normalizeTechnician("Tom A."), { value: "Tom Alvarez", ok: true, unassigned: false });
  assert.deepEqual(normalizeTechnician("Dev"), { value: "Dev Patel", ok: true, unassigned: false });
  assert.deepEqual(normalizeTechnician("Grace Lin"), { value: "Grace Lin", ok: true, unassigned: false });
  assert.deepEqual(normalizeTechnician(""), { value: null, ok: true, unassigned: true });
  assert.deepEqual(normalizeTechnician("Unknown Tech"), { value: null, ok: false, unassigned: true });
});

test("neighbourhood/zone derivation is exact and safe", () => {
  assert.equal(normalizeNeighbourhood("Fenwick"), "Fenwick");
  assert.equal(normalizeNeighbourhood(" fenwick "), "Fenwick");
  assert.equal(normalizeNeighbourhood("Dunmore"), null); // not a listed service area
  assert.equal(getZoneForNeighbourhood("Old Harbor"), "B");
  assert.equal(getZoneForNeighbourhood("Marlow Heights"), "A");
  const fenwick = resolveOrderZone("53 Station Road, Fenwick", "");
  assert.deepEqual({ zone: fenwick.zone, derived: fenwick.derived, matched: fenwick.matchedNeighbourhood }, { zone: "B", derived: true, matched: "Fenwick" });
  const dunmore = resolveOrderZone("88 Ridge Road, Dunmore", "");
  assert.equal(dunmore.zone, null);
  assert.equal(dunmore.derived, false);
  assert.match(dunmore.issue ?? "", /not a listed service area/i);
  const partial = resolveOrderZone("12 Fenwick Lane, Unknown Place", "");
  assert.equal(partial.zone, null);
  const explicit = resolveOrderZone("Whatever", "A");
  assert.deepEqual({ zone: explicit.zone, derived: explicit.derived }, { zone: "A", derived: false });
});

console.log("All parser tests passed.");
