/**
 * Pure, deterministic CSV field normalizers for Tidewell orders.
 * Source of truth: DOMAIN_RULES.md sections 2, 4.4, 5.3, 14 (overrides older data-pack notes).
 * No DB or env access here so parsers are directly unit-testable.
 */

export const EXPECTED_CSV_COLUMNS = [
  "order_id",
  "customer_name",
  "phone",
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
  "notes",
] as const;

export type CsvColumnName = (typeof EXPECTED_CSV_COLUMNS)[number];

export const CANONICAL_ORDER_STATUSES = [
  "completed",
  "scheduled",
  "in_progress",
  "awaiting_parts",
  "cancelled",
] as const;
export type CanonicalOrderStatus = (typeof CANONICAL_ORDER_STATUSES)[number];

/** Exact technician roster (DOMAIN_RULES 4.4). Never add names not on this roster. */
export const TECHNICIAN_ROSTER = [
  "Tom Alvarez",
  "Grace Lin",
  "Dev Patel",
  "Sam Okafor",
] as const;

/** Canonical 8 appliance_type values matching seed.sql / technician_coverage. */
export const SUPPORTED_APPLIANCES = [
  "washing machine",
  "dryer",
  "dishwasher",
  "refrigerator",
  "freezer",
  "electric oven",
  "electric cooktop",
  "built-in microwave",
] as const;
export type SupportedAppliance = (typeof SUPPORTED_APPLIANCES)[number];

/** Only the six listed serviceable neighbourhoods have a zone (DOMAIN_RULES 2.3). */
export const NEIGHBOURHOOD_ZONES: Readonly<Record<string, "A" | "B">> = {
  "Harlow Bay Central": "A",
  Eastgate: "A",
  "Marlow Heights": "A",
  Pinecrest: "B",
  "Old Harbor": "B",
  Fenwick: "B",
};

export interface NormalizedPhone {
  phone: string | null;
  phoneNormalized: string | null;
}

/**
 * Retains trimmed display phone and extracts digits for verification.
 * 11-digit US numbers starting with country code 1 normalize to the 10 national digits.
 * Never returns a matchable phoneNormalized for blank or implausibly short input.
 */
export function normalizePhone(raw: string | null | undefined): NormalizedPhone {
  const display = (raw ?? "").trim();
  if (!display) return { phone: null, phoneNormalized: null };

  let digits = display.replace(/\D/g, "");
  if (digits.length === 11 && digits.startsWith("1")) {
    digits = digits.slice(1);
  }
  if (digits.length < 7) {
    return { phone: display, phoneNormalized: null };
  }
  return { phone: display, phoneNormalized: digits };
}

/** Strictly extracts a 4-digit last-four credential (allows surrounding spaces/hyphens only). */
export function normalizePhoneLast4(raw: string | null | undefined): string | null {
  const compact = (raw ?? "").trim().replace(/[\s-]/g, "");
  return /^\d{4}$/.test(compact) ? compact : null;
}

export function lastFourOf(normalizedPhone: string | null | undefined): string | null {
  if (!normalizedPhone) return null;
  const digits = normalizedPhone.replace(/\D/g, "");
  return digits.length >= 4 ? digits.slice(-4) : null;
}

export interface NormalizedEmail {
  email: string | null;
  invalid: boolean;
}

export function normalizeEmail(raw: string | null | undefined): NormalizedEmail {
  const trimmed = (raw ?? "").trim().toLowerCase();
  if (!trimmed) return { email: null, invalid: false };
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmed)) {
    return { email: null, invalid: true };
  }
  return { email: trimmed, invalid: false };
}

export function normalizeCustomerName(raw: string | null | undefined): string {
  const collapsed = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!collapsed) return "";
  return collapsed
    .toLowerCase()
    .replace(/(^|[\s'-])(\p{L})/gu, (_match, prefix: string, letter: string) => prefix + letter.toUpperCase());
}

export function normalizeOrderId(raw: string | null | undefined): string {
  return (raw ?? "").trim().toUpperCase();
}

const STATUS_MAP: Readonly<Record<string, CanonicalOrderStatus>> = {
  completed: "completed",
  done: "completed",
  scheduled: "scheduled",
  "in-progress": "in_progress",
  "in progress": "in_progress",
  in_progress: "in_progress",
  "awaiting parts": "awaiting_parts",
  "awaiting-parts": "awaiting_parts",
  awaiting_parts: "awaiting_parts",
  canceled: "cancelled",
  cancelled: "cancelled",
};

export interface NormalizedStatus {
  status: CanonicalOrderStatus | null;
  known: boolean;
}

/** Maps documented variants only; unknown statuses return status=null, known=false (never guessed). */
export function normalizeStatus(raw: string | null | undefined): NormalizedStatus {
  const key = (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  const status = STATUS_MAP[key] ?? null;
  return { status, known: status !== null };
}

const MONTHS: Readonly<Record<string, number>> = {
  jan: 1, january: 1,
  feb: 2, february: 2,
  mar: 3, march: 3,
  apr: 4, april: 4,
  may: 5,
  jun: 6, june: 6,
  jul: 7, july: 7,
  aug: 8, august: 8,
  sep: 9, sept: 9, september: 9,
  oct: 10, october: 10,
  nov: 11, november: 11,
  dec: 12, december: 12,
};

export function isRealCalendarDate(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1900 || year > 2200 || month < 1 || month > 12 || day < 1) return false;
  const daysInMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return day <= daysInMonth;
}

function toIsoDate(year: number, month: number, day: number): string | null {
  if (!isRealCalendarDate(year, month, day)) return null;
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

export interface ParsedDateValue {
  value: string | null;
  ok: boolean;
}

/**
 * Explicit date formats only (DOMAIN_RULES 14.6):
 * - YYYY-MM-DD
 * - MM/DD/YYYY (US month-first; never reinterpreted as DD/MM)
 * - DD Mon YYYY (e.g. "16 Oct 2026", "30 Sep 2026")
 * - Mon DD, YYYY (e.g. "Sep 14, 2026", "Oct 5, 2026")
 * Blank -> null (ok=true). Non-blank unparseable -> null (ok=false, flagged/quarantined by caller).
 */
export function parseOrderDate(raw: string | null | undefined): ParsedDateValue {
  const s = (raw ?? "").trim();
  if (!s) return { value: null, ok: true };

  let m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s);
  if (m) {
    const value = toIsoDate(Number(m[1]), Number(m[2]), Number(m[3]));
    return { value, ok: value !== null };
  }

  m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(s);
  if (m) {
    const value = toIsoDate(Number(m[3]), Number(m[1]), Number(m[2]));
    return { value, ok: value !== null };
  }

  m = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS[m[2].toLowerCase()];
    const value = month ? toIsoDate(Number(m[3]), month, Number(m[1])) : null;
    return { value, ok: value !== null };
  }

  m = /^([A-Za-z]+)\s+(\d{1,2}),?\s+(\d{4})$/.exec(s);
  if (m) {
    const month = MONTHS[m[1].toLowerCase()];
    const value = month ? toIsoDate(Number(m[3]), month, Number(m[2])) : null;
    return { value, ok: value !== null };
  }

  return { value: null, ok: false };
}

export interface ParsedTimestamp {
  value: string | null;
  isoDate: string | null;
  ok: boolean;
  timestampMs: number | null;
}

/** Parses updated_at into an ISO timestamptz (YYYY-MM-DD in supplied CSV -> midnight UTC). */
export function parseUpdatedAt(raw: string | null | undefined): ParsedTimestamp {
  const s = (raw ?? "").trim();
  if (!s) return { value: null, isoDate: null, ok: false, timestampMs: null };

  const dateOnly = parseOrderDate(s);
  if (dateOnly.value) {
    const ms = Date.parse(`${dateOnly.value}T00:00:00.000Z`);
    return { value: new Date(ms).toISOString(), isoDate: dateOnly.value, ok: true, timestampMs: ms };
  }

  const dt = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?(Z|[+-]\d{2}:?\d{2})?$/.exec(s);
  if (dt) {
    const isoDay = toIsoDate(Number(dt[1]), Number(dt[2]), Number(dt[3]));
    const hh = Number(dt[4]);
    const mm = Number(dt[5]);
    const ss = dt[6] ? Number(dt[6]) : 0;
    if (isoDay && hh < 24 && mm < 60 && ss < 60) {
      const zone = dt[7] ? (dt[7].length === 5 ? `${dt[7].slice(0, 3)}:${dt[7].slice(3)}` : dt[7]) : "Z";
      const iso = `${isoDay}T${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}:${String(ss).padStart(2, "0")}${zone}`;
      const ms = Date.parse(iso);
      if (!Number.isNaN(ms)) {
        return { value: new Date(ms).toISOString(), isoDate: isoDay, ok: true, timestampMs: ms };
      }
    }
  }

  return { value: null, isoDate: null, ok: false, timestampMs: null };
}

export interface ParsedMoney {
  value: number | null;
  ambiguous: boolean;
  ok: boolean;
}

/**
 * Unambiguous decimal amounts only. '178,00' (comma decimal with no dot) is ambiguous -> NULL + flag.
 * Never silently converts comma-decimal values or treats blank as zero.
 */
export function parseMoney(raw: string | null | undefined): ParsedMoney {
  const s = (raw ?? "").trim();
  if (!s) return { value: null, ambiguous: false, ok: true };

  const withoutCurrency = s.replace(/^\$\s*/, "").trim();

  if (/^\d+,\d{1,2}$/.test(withoutCurrency)) {
    return { value: null, ambiguous: true, ok: false };
  }

  if (/^\d+(\.\d{1,2})?$/.test(withoutCurrency)) {
    const value = Math.round(Number(withoutCurrency) * 100) / 100;
    return Number.isFinite(value) ? { value, ambiguous: false, ok: true } : { value: null, ambiguous: false, ok: false };
  }

  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(withoutCurrency)) {
    const value = Math.round(Number(withoutCurrency.replace(/,/g, "")) * 100) / 100;
    return Number.isFinite(value) ? { value, ambiguous: false, ok: true } : { value: null, ambiguous: false, ok: false };
  }

  return { value: null, ambiguous: false, ok: false };
}

export interface ParsedPaidStatus {
  value: boolean | null;
  ok: boolean;
}

/** Missing paid means NULL (unknown), never false/unpaid. */
export function parsePaidStatus(raw: string | null | undefined): ParsedPaidStatus {
  const s = (raw ?? "").trim().toLowerCase();
  if (s === "") return { value: null, ok: true };
  if (s === "yes" || s === "y" || s === "true") return { value: true, ok: true };
  if (s === "no" || s === "n" || s === "false") return { value: false, ok: true };
  return { value: null, ok: false };
}

export interface ParsedWindow {
  value: string | null;
  ok: boolean;
}

const TIME_WINDOWS: Readonly<Record<string, string>> = {
  "8-12": "8:00-12:00",
  "8:00-12:00": "8:00-12:00",
  "08:00-12:00": "8:00-12:00",
  morning: "8:00-12:00",
  "12-16": "12:00-16:00",
  "12:00-16:00": "12:00-16:00",
  afternoon: "12:00-16:00",
  "16-19": "16:00-19:00",
  "16:00-19:00": "16:00-19:00",
  evening: "16:00-19:00",
};

export function normalizeTimeWindow(raw: string | null | undefined): ParsedWindow {
  const s = (raw ?? "").trim().toLowerCase().replace(/\s*-\s*/g, "-");
  if (!s) return { value: null, ok: true };
  const value = TIME_WINDOWS[s] ?? null;
  return { value, ok: value !== null };
}

export interface NormalizedApplianceResult {
  value: SupportedAppliance | null;
  ok: boolean;
}

const APPLIANCE_ALIASES: Readonly<Record<string, SupportedAppliance>> = {
  "washing machine": "washing machine",
  washer: "washing machine",
  "washing machines": "washing machine",
  dryer: "dryer",
  "electric dryer": "dryer",
  "tumble dryer": "dryer",
  "tumble dryers (electric)": "dryer",
  dryers: "dryer",
  dishwasher: "dishwasher",
  dishwashers: "dishwasher",
  refrigerator: "refrigerator",
  fridge: "refrigerator",
  refrigerators: "refrigerator",
  freezer: "freezer",
  freezers: "freezer",
  "electric oven": "electric oven",
  "electric ovens": "electric oven",
  "electric cooktop": "electric cooktop",
  "electric cooktops": "electric cooktop",
  "built-in microwave": "built-in microwave",
  "built in microwave": "built-in microwave",
  "built-in microwaves": "built-in microwave",
};

export function normalizeAppliance(raw: string | null | undefined): NormalizedApplianceResult {
  const s = (raw ?? "").trim().toLowerCase().replace(/\s+/g, " ");
  if (!s) return { value: null, ok: true };
  const value = APPLIANCE_ALIASES[s] ?? null;
  return { value, ok: value !== null };
}

/** Validation-helper alias (IMPLEMENTATION_CHECKLIST 6.1). */
export const normalizeApplianceType = normalizeAppliance;

export interface NormalizedTechnician {
  value: string | null;
  ok: boolean;
  unassigned: boolean;
}

const TECHNICIAN_ALIASES: Readonly<Record<string, string>> = {
  "tom a.": "Tom Alvarez",
  "tom a": "Tom Alvarez",
  dev: "Dev Patel",
};

/** Only official roster names and unambiguous documented aliases; unknown names left unassigned + flagged. */
export function normalizeTechnician(raw: string | null | undefined): NormalizedTechnician {
  const collapsed = (raw ?? "").trim().replace(/\s+/g, " ");
  if (!collapsed) return { value: null, ok: true, unassigned: true };

  const lower = collapsed.toLowerCase();
  const fromRoster = TECHNICIAN_ROSTER.find((name) => name.toLowerCase() === lower);
  if (fromRoster) return { value: fromRoster, ok: true, unassigned: false };

  const alias = TECHNICIAN_ALIASES[lower];
  if (alias) return { value: alias, ok: true, unassigned: false };

  return { value: null, ok: false, unassigned: true };
}

/**
 * Exact-name neighbourhood matching only (IMPLEMENTATION_CHECKLIST 6.1 / DOMAIN_RULES 2.3).
 * Never fuzzy-matches street names or partial addresses, and never maps Dunmore/Ashby to a zone.
 */
export function normalizeNeighbourhood(raw: string | null | undefined): string | null {
  const s = (raw ?? "").trim().replace(/\s+/g, " ").toLowerCase();
  if (!s) return null;
  const canonical = Object.keys(NEIGHBOURHOOD_ZONES).find((name) => name.toLowerCase() === s);
  return canonical ?? null;
}

export function getZoneForNeighbourhood(raw: string | null | undefined): "A" | "B" | null {
  const canonical = normalizeNeighbourhood(raw);
  return canonical ? NEIGHBOURHOOD_ZONES[canonical] : null;
}

export interface ZoneResolution {
  zone: "A" | "B" | null;
  derived: boolean;
  matchedNeighbourhood: string | null;
  lastAddressSegment: string | null;
  issue: string | null;
}

/**
 * Preserves explicit valid zone A/B. When zone is missing, derives ONLY from an exact listed
 * neighbourhood appearing as a full comma-separated address segment (preferring the last segment).
 * Dunmore/Ashby or partial street matches never derive a zone.
 */
export function resolveOrderZone(
  addressRaw: string | null | undefined,
  zoneRaw: string | null | undefined,
): ZoneResolution {
  const z = (zoneRaw ?? "").trim().toUpperCase();
  const segments = (addressRaw ?? "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  const lastSegment = segments.length ? segments[segments.length - 1] : null;

  if (z === "A" || z === "B") {
    return { zone: z, derived: false, matchedNeighbourhood: null, lastAddressSegment: lastSegment, issue: null };
  }
  if (z !== "") {
    return {
      zone: null,
      derived: false,
      matchedNeighbourhood: null,
      lastAddressSegment: lastSegment,
      issue: `unknown zone value '${zoneRaw}' stored as NULL`,
    };
  }

  // Exact segment match, last segment preferred.
  const candidates = [...segments].reverse();
  for (const segment of candidates) {
    const canonical = normalizeNeighbourhood(segment);
    if (canonical) {
      const zone = NEIGHBOURHOOD_ZONES[canonical];
      return {
        zone,
        derived: true,
        matchedNeighbourhood: canonical,
        lastAddressSegment: lastSegment,
        issue: null,
      };
    }
  }

  return {
    zone: null,
    derived: false,
    matchedNeighbourhood: null,
    lastAddressSegment: lastSegment,
    issue: lastSegment
      ? `missing zone not derivable from exact listed neighbourhood (last address segment '${lastSegment}' is not a listed service area)`
      : "missing zone and no address segment available",
  };
}
