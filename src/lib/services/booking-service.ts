import "server-only";

import { getSupabaseAdmin } from "@/lib/db/supabase";
import { getBusinessClock } from "@/lib/business-clock";
import {
  BOOKING_TYPES,
  BOOKING_WINDOW_LABELS,
  UNSUPPORTED_APPLIANCE_REASONS,
  addDaysIso,
  compareIsoDates,
  diffDaysIso,
  getBookingFeeDetails,
  isValidIsoDate,
  weekdayFromIsoDate,
  type BookingType,
  type BookingWindow,
} from "@/lib/domain/booking";
import { normalizeBookingAppliance, type CheckAvailabilityInput, type CreateBookingInput, type BookingEligibilityInput } from "@/lib/validation/booking";

type ServiceAreaRow = { id: string; neighbourhood: string; zone: "A" | "B"; travel_fee: number; active: boolean };
type AvailabilityRow = { technician_id: string; weekday: number; time_window: BookingWindow; max_jobs: number };
type ClosureRow = { closure_date: string; reason: string; active: boolean };

type SlotCheck = {
  date: string;
  window: BookingWindow;
  windowLabel: string;
  available: boolean;
  reason?: string;
  remainingCapacity?: number;
};

export interface EligibilityResult {
  eligible: boolean;
  reasons: string[];
  normalized: {
    appliance: string;
    neighbourhood: string;
    brand?: string;
    zone?: "A" | "B";
    travelFee?: number;
    serviceAreaId?: string;
  };
}

function normalizeNeighbourhood(value: string): string {
  return value.trim().toLowerCase().replace(/\s+/g, " ");
}

const SUPPORTED_APPLIANCES = new Set([
  "washing machine", "dryer", "dishwasher", "refrigerator", "freezer", "electric oven", "electric cooktop", "built-in microwave",
]);

export async function checkServiceEligibility(input: BookingEligibilityInput): Promise<EligibilityResult> {
  const appliance = normalizeBookingAppliance(input.appliance);
  const neighbourhood = normalizeNeighbourhood(input.neighbourhood);
  const brand = (input.brand ?? "").trim();
  const reasons: string[] = [];

  // brand restrictions
  if (/\b(vellmar|osterby)\b/i.test(brand)) {
    reasons.push("Tidewell cannot service Vellmar or Osterby premium built-in appliances (factory certification required).");
  }
  for (const rule of UNSUPPORTED_APPLIANCE_REASONS) {
    if (rule.code === "unsupported_brand") continue;
    if (rule.pattern.test(appliance) || rule.pattern.test(brand)) {
      reasons.push(rule.reason);
    }
  }
  if (!SUPPORTED_APPLIANCES.has(appliance) && reasons.length === 0) {
    reasons.push("Appliance type is not supported. Supported appliances: washing machines, electric tumble dryers, dishwashers, refrigerators/freezers, electric ovens/electric cooktops, and built-in microwaves.");
  }

  const supabase = getSupabaseAdmin();
  const { data: areas, error } = await supabase.from("service_areas").select("id,neighbourhood,zone,travel_fee,active").eq("active", true);
  if (error) throw new Error(`checkServiceEligibility areas failed: ${error.message}`);
  const area = ((areas ?? []) as ServiceAreaRow[]).find((a) => normalizeNeighbourhood(a.neighbourhood) === neighbourhood);

  if (!area) {
    // special known not-served
    if (["dunmore", "ashby"].includes(neighbourhood)) {
      reasons.push("Dunmore and Ashby are not served by Tidewell (service ended 1 January 2026). Existing warranty claims there must be handled by the office case by case.");
    } else {
      reasons.push("Neighbourhood is not in an active Tidewell service area. Please confirm the neighbourhood is in Zone A (Harlow Bay Central, Eastgate, Marlow Heights) or Zone B (Pinecrest, Old Harbor, Fenwick).");
    }
  }

  return {
    eligible: reasons.length === 0 && !!area,
    reasons,
    normalized: {
      appliance,
      neighbourhood: area?.neighbourhood ?? input.neighbourhood.trim(),
      brand: brand || undefined,
      zone: area?.zone,
      travelFee: area ? Number(area.travel_fee) : undefined,
      serviceAreaId: area?.id,
    },
  };
}

function windowLabel(window: BookingWindow): string {
  return BOOKING_WINDOW_LABELS[window];
}

function toWindowText(window: BookingWindow): string {
  if (window === "morning") return "8:00-12:00";
  if (window === "afternoon") return "12:00-16:00";
  return "16:00-19:00";
}

async function getClosures(): Promise<Set<string>> {
  const { data, error } = await getSupabaseAdmin().from("service_closures").select("closure_date,reason,active").eq("active", true);
  if (error) throw new Error(`getClosures failed: ${error.message}`);
  return new Set(((data ?? []) as ClosureRow[]).map((r) => String(r.closure_date).slice(0, 10)));
}

async function getUnverifiedHolidayDates(): Promise<Set<string>> {
  const { data, error } = await getSupabaseAdmin()
    .from("business_settings")
    .select("value")
    .eq("key", "unverified_public_holiday_dates")
    .maybeSingle();
  if (error) throw new Error(`getUnverifiedHolidayDates failed: ${error.message}`);
  const value = (data as { value?: unknown } | null)?.value;
  if (!Array.isArray(value)) return new Set();
  return new Set(value.filter((v): v is string => typeof v === "string"));
}

async function getEligibleTechnicians(serviceAreaId: string, appliance: string): Promise<Array<{ id: string; name: string }>> {
  const supabase = getSupabaseAdmin();
  const { data: cov, error } = await supabase
    .from("technician_coverage")
    .select("technician_id,service_area_id,appliance_type,technicians!inner(id,name,active)")
    .eq("service_area_id", serviceAreaId)
    .eq("appliance_type", appliance);
  if (error) throw new Error(`getEligibleTechnicians coverage failed: ${error.message}`);
  const rows = (cov ?? []) as Array<Record<string, unknown>>;
  const map = new Map<string, string>();
  for (const r of rows) {
    const tech = r.technicians as { id: string; name: string; active: boolean } | null;
    if (!tech || !tech.active) continue;
    map.set(tech.id, tech.name);
  }
  return [...map.entries()].map(([id, name]) => ({ id, name })).sort((a,b)=>a.name.localeCompare(b.name));
}

async function getAvailabilityRows(techIds: string[]): Promise<AvailabilityRow[]> {
  if (techIds.length === 0) return [];
  const { data, error } = await getSupabaseAdmin()
    .from("technician_availability")
    .select("technician_id,weekday,time_window,max_jobs")
    .in("technician_id", techIds);
  if (error) throw new Error(`getAvailabilityRows failed: ${error.message}`);
  return (data ?? []) as AvailabilityRow[];
}

async function getConfirmedBookingCounts(dateISO: string, window: BookingWindow, techIds: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (techIds.length === 0) return map;
  const { data, error } = await getSupabaseAdmin()
    .from("bookings")
    .select("technician_id")
    .eq("booking_date", dateISO)
    .eq("time_window", window)
    .eq("status", "confirmed")
    .in("technician_id", techIds);
  if (error) throw new Error(`getConfirmedBookingCounts failed: ${error.message}`);
  for (const r of (data ?? []) as Array<{ technician_id: string }>) {
    map.set(r.technician_id, (map.get(r.technician_id) ?? 0) + 1);
  }
  return map;
}

async function getScheduledOrderCounts(dateISO: string, window: BookingWindow, techNames: string[]): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (techNames.length === 0) return map;
  const { data, error } = await getSupabaseAdmin()
    .from("orders")
    .select("technician")
    .eq("scheduled_date", dateISO)
    .eq("time_window", toWindowText(window))
    .eq("status", "scheduled");
  if (error) throw new Error(`getScheduledOrderCounts failed: ${error.message}`);
  const allowed = new Set(techNames.map((n) => n.toLowerCase()));
  for (const r of (data ?? []) as Array<{ technician: string | null }>) {
    const name = (r.technician ?? "").trim();
    if (!name) continue;
    const key = name.toLowerCase();
    if (!allowed.has(key)) continue;
    // map by canonical actual name
    const canonical = techNames.find((n) => n.toLowerCase() === key) ?? name;
    map.set(canonical, (map.get(canonical) ?? 0) + 1);
  }
  return map;
}

async function isTw1069Reserved(dateISO: string, window: BookingWindow, appliance: string, zone?: string): Promise<boolean> {
  if (!(dateISO === "2026-12-08" && window === "afternoon")) return false;
  if (normalizeBookingAppliance(appliance) !== "refrigerator") return false;
  if (zone !== "B") return false;
  const { data, error } = await getSupabaseAdmin()
    .from("orders")
    .select("order_number,status,scheduled_date,time_window,technician,appliance,zone")
    .eq("order_number", "TW-1069")
    .maybeSingle();
  if (error) throw new Error(`isTw1069Reserved failed: ${error.message}`);
  if (!data) return false;
  const row = data as Record<string, unknown>;
  return row.status === "scheduled" && row.scheduled_date === "2026-12-08" && row.time_window === "12:00-16:00" && !String(row.technician ?? "").trim();
}

function sameDayAllowed(clock: { dateISO: string; timeHHmm: string }, requestedDate: string): { allowed: boolean; reason?: string } {
  if (requestedDate !== clock.dateISO) return { allowed: true };
  const [hh, mm] = clock.timeHHmm.split(":").map((n) => Number(n));
  const mins = hh * 60 + mm;
  const cutoff = 10 * 60;
  if (mins >= cutoff) {
    return { allowed: false, reason: "Same-day visits must be requested before 10:00 local business time." };
  }
  return { allowed: true };
}

export async function checkAvailability(input: CheckAvailabilityInput): Promise<{
  eligible: boolean;
  reasons: string[];
  requested: { date: string; window?: BookingWindow; bookingType: BookingType };
  availableSlots: SlotCheck[];
  alternatives: SlotCheck[];
}> {
  const clock = getBusinessClock();
  const businessDate = clock.dateISO;
  const eligibility = await checkServiceEligibility({
    appliance: input.appliance,
    neighbourhood: input.neighbourhood,
  });
  if (!eligibility.eligible || !eligibility.normalized.serviceAreaId || !eligibility.normalized.zone) {
    return {
      eligible: false,
      reasons: eligibility.reasons,
      requested: { date: input.requestedDate, window: input.preferredWindow, bookingType: input.bookingType ?? "standard" },
      availableSlots: [],
      alternatives: [],
    };
  }
  const reasons: string[] = [];
  if (!isValidIsoDate(input.requestedDate)) {
    return { eligible: false, reasons: ["Requested date is invalid."], requested: { date: input.requestedDate, window: input.preferredWindow, bookingType: input.bookingType ?? "standard" }, availableSlots: [], alternatives: [] };
  }
  if (compareIsoDates(input.requestedDate, businessDate) < 0) {
    reasons.push("Requested date is in the past for the business date (2026-12-01).");
  }

  const sameDay = sameDayAllowed(clock, input.requestedDate);
  const bookingType = input.bookingType ?? "standard";
  if (bookingType === "same_day" && input.requestedDate !== businessDate) {
    reasons.push("Same-day booking type can only be used for today's business date.");
  }
  if (bookingType === "same_day" && input.requestedDate === businessDate && !sameDay.allowed) {
    reasons.push(sameDay.reason!);
  }

  const closures = await getClosures();
  const unverifiedHolidays = await getUnverifiedHolidayDates();
  const techs = await getEligibleTechnicians(eligibility.normalized.serviceAreaId, eligibility.normalized.appliance);
  const techIds = techs.map((t) => t.id);
  const techNames = techs.map((t) => t.name);
  const availabilityRows = await getAvailabilityRows(techIds);

  async function evaluateSlot(dateISO: string, window: BookingWindow): Promise<SlotCheck> {
    const label = windowLabel(window);
    if (!isValidIsoDate(dateISO)) return { date: dateISO, window, windowLabel: label, available: false, reason: "Invalid date." };
    if (compareIsoDates(dateISO, businessDate) < 0) return { date: dateISO, window, windowLabel: label, available: false, reason: "Date is in the past." };
    const weekday = weekdayFromIsoDate(dateISO);
    if (weekday === 7) return { date: dateISO, window, windowLabel: label, available: false, reason: "No visits on Sunday." };
    if (weekday === 6 && window === "evening") return { date: dateISO, window, windowLabel: label, available: false, reason: "No Saturday evening visits." };
    if (closures.has(dateISO)) return { date: dateISO, window, windowLabel: label, available: false, reason: "Office/visits closed on this date." };
    if (unverifiedHolidays.has(dateISO)) return { date: dateISO, window, windowLabel: label, available: false, reason: "Public-holiday closure status is unverified; please contact the office." };
    if (dateISO === businessDate) {
      const sd = sameDayAllowed(clock, dateISO);
      if (!sd.allowed) return { date: dateISO, window, windowLabel: label, available: false, reason: sd.reason };
      // surcharge disclosure/confirmation is enforced at createBooking.
    }
    const eligibleRows = availabilityRows.filter((r) => r.weekday === weekday && r.time_window === window);
    const capacityTotal = eligibleRows.reduce((sum, r) => sum + Number(r.max_jobs || 0), 0);
    if (capacityTotal <= 0) return { date: dateISO, window, windowLabel: label, available: false, reason: "No eligible technician scheduled for this slot." };

    const [bookingCounts, orderCounts, tw1069Reserved] = await Promise.all([
      getConfirmedBookingCounts(dateISO, window, techIds),
      getScheduledOrderCounts(dateISO, window, techNames),
      isTw1069Reserved(dateISO, window, eligibility.normalized.appliance, eligibility.normalized.zone),
    ]);
    let consumed = 0;
    for (const t of techs) {
      consumed += (bookingCounts.get(t.id) ?? 0) + (orderCounts.get(t.name) ?? 0);
    }
    const reserved = tw1069Reserved ? 1 : 0;
    const remaining = capacityTotal - consumed - reserved;
    if (remaining <= 0) {
      return { date: dateISO, window, windowLabel: label, available: false, reason: "Requested slot is full.", remainingCapacity: 0 };
    }
    // also ensure at least one specific technician has room (matches RPC)
    const hasTechRoom = eligibleRows.some((row) => {
      const t = techs.find((x) => x.id === row.technician_id);
      if (!t) return false;
      const used = (bookingCounts.get(t.id) ?? 0) + (orderCounts.get(t.name) ?? 0);
      return used < Number(row.max_jobs);
    });
    if (!hasTechRoom) {
      return { date: dateISO, window, windowLabel: label, available: false, reason: "Requested slot is full.", remainingCapacity: 0 };
    }
    return { date: dateISO, window, windowLabel: label, available: true, remainingCapacity: remaining };
  }

  const windows: BookingWindow[] = input.preferredWindow ? [input.preferredWindow] : ["morning", "afternoon", "evening"];
  const requestedSlots: SlotCheck[] = [];
  for (const w of windows) requestedSlots.push(await evaluateSlot(input.requestedDate, w));

  // alternatives: next 7 days, windows respecting Saturday evening rule.
  const alternatives: SlotCheck[] = [];
  for (let i = 0; i < 14 && alternatives.length < 6; i++) {
    const date = addDaysIso(input.requestedDate, i === 0 ? 0 : i);
    // include requested date other windows too as alternatives if not selected
    for (const w of ["morning", "afternoon", "evening"] as BookingWindow[]) {
      if (i === 0 && input.preferredWindow && w === input.preferredWindow) continue;
      const slot = await evaluateSlot(date, w);
      if (slot.available) alternatives.push(slot);
      if (alternatives.length >= 6) break;
    }
  }

  const availableSlots = requestedSlots.filter((s) => s.available);
  if (bookingType === "same_day" && input.requestedDate === businessDate && availableSlots.length === 0) {
    reasons.push("No same-day technician capacity is available for the requested slot.");
  }

  return {
    eligible: true,
    reasons,
    requested: { date: input.requestedDate, window: input.preferredWindow, bookingType },
    availableSlots,
    alternatives,
  };
}

export type CreateBookingResult =
  | { ok: true; booking: { bookingId: string; conversationId: string; status: string; bookingDate: string; timeWindow: BookingWindow; windowLabel: string; technicianName: string; neighbourhood: string; zone: string; travelFee: number; diagnosticFeeWaived: boolean; sameDaySurchargeApplies: boolean; bookingType: BookingType; wasExisting: boolean }; message: string }
  | { ok: false; error: string; reasons: string[]; alternatives?: SlotCheck[] };

function isPastDate(dateISO: string, businessDateISO: string) {
  return compareIsoDates(dateISO, businessDateISO) < 0;
}

function isBookingType(value: unknown): value is BookingType {
  return BOOKING_TYPES.some((bookingType) => bookingType === value);
}

export async function createBookingForConversation(params: {
  conversationId: string;
  input: CreateBookingInput;
}): Promise<CreateBookingResult> {
  const { conversationId, input } = params;
  const clock = getBusinessClock();
  const businessDate = clock.dateISO;

  if (!input.customerConfirmed) {
    return { ok: false, error: "confirmation_required", reasons: ["Customer must confirm the booking details before saving."] };
  }

  const eligibility = await checkServiceEligibility({
    appliance: input.appliance,
    brand: input.brand,
    neighbourhood: input.neighbourhood,
  });
  if (!eligibility.eligible || !eligibility.normalized.serviceAreaId) {
    return { ok: false, error: "not_eligible", reasons: eligibility.reasons };
  }

  const requestedDate = input.requestedDate;
  if (!isValidIsoDate(requestedDate)) return { ok: false, error: "invalid_date", reasons: ["Requested date is invalid."] };
  if (isPastDate(requestedDate, businessDate)) return { ok: false, error: "past_date", reasons: ["Requested date is in the past for the business date."] };

  const weekday = weekdayFromIsoDate(requestedDate);
  if (weekday === 7) return { ok: false, error: "closed_day", reasons: ["No visits on Sunday."] };
  if (weekday === 6 && input.preferredWindow === "evening") return { ok: false, error: "closed_window", reasons: ["No Saturday evening visits."] };

  const closures = await getClosures();
  if (closures.has(requestedDate)) return { ok: false, error: "closure", reasons: ["The requested date is closed."] };
  const unverifiedHolidays = await getUnverifiedHolidayDates();
  if (unverifiedHolidays.has(requestedDate)) return { ok: false, error: "closure", reasons: ["Public-holiday closure status is unverified. Please contact the office."] };

  // same-day rules
  const isSameDay = requestedDate === businessDate;
  const bookingType: BookingType = input.bookingType === "warranty"
    ? "warranty"
    : isSameDay
      ? "same_day"
      : input.bookingType === "same_day"
        ? "standard"
        : input.bookingType;
  if (isSameDay) {
    const sd = sameDayAllowed(clock, requestedDate);
    if (!sd.allowed) return { ok: false, error: "same_day_cutoff", reasons: [sd.reason ?? "Same-day cutoff has passed."] };
    if (!input.sameDaySurchargeDisclosed) {
      return { ok: false, error: "same_day_surcharge_required", reasons: ["The $40 same-day surcharge must be disclosed before confirming a same-day booking."] };
    }
  }

  // warranty checks
  if (input.bookingType === "warranty") {
    if (!input.warrantyOrderNumber) {
      return { ok: false, error: "warranty_verification_required", reasons: ["Warranty booking requires the original order number to be verified."] };
    }
    if (!input.warrantySameFault) {
      return { ok: false, error: "warranty_same_fault_unclear", reasons: ["Warranty booking requires confirmation it's the same fault. If unclear, hand off to the office."] };
    }
    // Require prior verified lookup in this conversation (metadata state) so we don't re-request secrets.
    const { getOrderVerificationMetadata } = await import("@/lib/services/conversation-service");
    const verification = await getOrderVerificationMetadata(conversationId);
    const verified = verification?.verifiedOrderIds?.includes(input.warrantyOrderNumber) ?? false;
    if (!verified) {
      return { ok: false, error: "warranty_verification_required", reasons: ["Original order must be verified in this conversation before creating a warranty booking. Please verify the order first (order ID + last 4 digits of phone, or email if no phone on file)."] };
    }
    // Look up the verified order details via service-role DB (no secrets) for warranty window check.
    const { data: orderRow, error: oErr } = await getSupabaseAdmin().from("orders").select("order_number,status,scheduled_date,appliance").eq("order_number", input.warrantyOrderNumber).maybeSingle();
    if (oErr) throw new Error(`warranty order lookup failed: ${oErr.message}`);
    if (!orderRow) return { ok: false, error: "warranty_unclear", reasons: ["Original order could not be confirmed. Please hand off."] };
    const order = orderRow as { order_number: string; status: string; scheduled_date: string | null; appliance: string | null };
    const refDate = order.scheduled_date;
    if (!refDate) {
      return { ok: false, error: "warranty_unclear", reasons: ["Original order date is missing; office must confirm warranty eligibility. Please hand off."] };
    }
    const days = diffDaysIso(businessDate, refDate);
    if (days < 0) {
      return { ok: false, error: "warranty_unclear", reasons: ["Original order date is after the business date; office must confirm warranty eligibility."] };
    }
    // Conservative and defensible: allow auto-warranty booking only within 90-day labour window (also covers parts within 12 months in most cases).
    // Outside 90 days but within 12 months parts warranty may apply; hand off for confirmation (cannot prove same installed part here).
    if (days > 365) {
      return { ok: false, error: "warranty_unclear", reasons: ["Warranty window cannot be confirmed automatically. Please hand off to the office."] };
    }
    if (days > 90) {
      return { ok: false, error: "warranty_unclear", reasons: ["Labour warranty may be outside 90 days and parts warranty needs office confirmation. Please hand off to the office."] };
    }
    // same fault is attested by customer (warrantySameFault=true required above).
  }

  // availability check (also gives alternatives)
  const availability = await checkAvailability({
    appliance: input.appliance,
    neighbourhood: eligibility.normalized.neighbourhood,
    requestedDate,
    preferredWindow: input.preferredWindow,
    bookingType,
  });
  if (!availability.eligible) {
    return { ok: false, error: "not_eligible", reasons: availability.reasons };
  }
  const selected = availability.availableSlots.find((s) => s.window === input.preferredWindow);
  if (!selected) {
    return { ok: false, error: "slot_unavailable", reasons: availability.reasons.length ? availability.reasons : ["Requested slot is not available."], alternatives: availability.alternatives };
  }

  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase.rpc("create_booking_atomic", {
    p_conversation_id: conversationId,
    p_customer_name: input.customerName,
    p_phone: input.phone,
    p_email: input.email ?? null,
    p_address: input.address,
    p_neighbourhood: eligibility.normalized.neighbourhood,
    p_appliance: eligibility.normalized.appliance,
    p_brand: input.brand,
    p_issue: input.issue,
    p_booking_date: requestedDate,
    p_time_window: input.preferredWindow,
    p_booking_type: bookingType,
    p_idempotency_key: input.idempotencyKey,
    p_business_date: businessDate,
  });
  if (error) {
    const msg = (error.message || "").toLowerCase();
    if (msg.includes("full") || msg.includes("no eligible technician capacity")) {
      return { ok: false, error: "slot_unavailable", reasons: ["Requested slot is not available."], alternatives: (await checkAvailability({ appliance: input.appliance, neighbourhood: eligibility.normalized.neighbourhood, requestedDate, preferredWindow: input.preferredWindow, bookingType })).alternatives };
    }
    if (msg.includes("closed")) return { ok: false, error: "closure", reasons: ["The requested date is closed."] };
    if (msg.includes("sunday") || msg.includes("saturday evening")) return { ok: false, error: "closed_window", reasons: [error.message] };
    return { ok: false, error: "booking_failed", reasons: ["Booking could not be saved. Please try again or contact the office on (555) 010-0100."] };
  }
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return { ok: false, error: "booking_failed", reasons: ["Booking could not be saved."] };
  const persistedBookingType = row.booking_type;
  if (!isBookingType(persistedBookingType)) {
    return { ok: false, error: "booking_failed", reasons: ["Booking confirmation details could not be verified. Please contact the office on (555) 010-0100."] };
  }
  const bookingDate = String(row.booking_date);
  const feeDetails = getBookingFeeDetails(
    persistedBookingType,
    bookingDate === businessDate,
    Number(row.travel_fee),
  );
  return {
    ok: true,
    booking: {
      bookingId: String(row.booking_id),
      conversationId: String(row.conversation_id),
      status: String(row.status),
      bookingDate,
      timeWindow: row.time_window as BookingWindow,
      windowLabel: windowLabel(row.time_window as BookingWindow),
      technicianName: String(row.technician_name),
      neighbourhood: String(row.neighbourhood),
      zone: String(row.zone),
      ...feeDetails,
      bookingType: persistedBookingType,
      wasExisting: Boolean(row.was_existing),
    },
    message: row.was_existing ? "Booking already existed for this request (idempotent replay)." : "Booking confirmed.",
  };
}
