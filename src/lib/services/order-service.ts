import "server-only";

import { timingSafeEqual } from "node:crypto";
import { getSupabaseAdmin } from "@/lib/db/supabase";
import { getBusinessDateISO } from "@/lib/business-clock";
import {
  CANONICAL_ORDER_STATUSES,
  TECHNICIAN_ROSTER,
  lastFourOf,
  normalizeEmail,
  normalizeOrderId,
  normalizePhoneLast4,
  type CanonicalOrderStatus,
} from "@/lib/domain/order-normalization";
import { getOrderVerificationMetadata } from "@/lib/services/conversation-service";
import {
  MAX_FAILED_VERIFICATION_ATTEMPTS,
  createInitialVerificationMetadata,
  type OrderVerificationMetadata,
} from "@/lib/validation/order";

export const OFFICE_PHONE = "(555) 010-0100";

/**
 * Single generic failure message for unknown orders, wrong last-4, wrong email, missing
 * credentials and locked conversations (DOMAIN_RULES 5.1: never reveal order existence).
 */
export const ORDER_VERIFICATION_FAILED_MESSAGE =
  `I couldn't verify those order details. Please check the order number and the last four digits of the phone number on the order (or the email address on the order if no phone number is on file). ` +
  `If you're unable to verify, our office team can help on ${OFFICE_PHONE}.`;

export interface OrderRow {
  id: number;
  order_number: string;
  customer_name: string;
  phone: string | null;
  phone_normalized: string | null;
  email: string | null;
  address: string | null;
  zone: string | null;
  appliance: string | null;
  issue: string | null;
  status: string;
  technician: string | null;
  scheduled_date: string | null;
  time_window: string | null;
  total_amount: number | string | null;
  paid: boolean | null;
  updated_at: string | null;
  internal_notes: string | null;
  imported_at?: string;
}

export interface CustomerSafeOrder {
  orderNumber: string;
  status: CanonicalOrderStatus;
  appliance: string | null;
  issue: string | null;
  scheduledDate: string | null;
  timeWindow: string | null;
  technician: string | null;
  zone: "A" | "B" | null;
  totalAmount: number | null;
  paid: boolean | null;
}

export type PaymentStatusLabel = "paid" | "unpaid" | "unknown" | "not_applicable";

export interface OrderStatusMessageData {
  status: string;
  summary: string;
  isStale: boolean;
  confirmedVisitDate: string | null;
  timeWindow: string | null;
  technicianName: string | null;
  technicianAssigned: boolean;
  canGiveNewVisitDate: boolean;
  mustNotGiveVisitDate: boolean;
  paymentStatus: PaymentStatusLabel;
  paymentNote: string | null;
  details: string[];
  warnings: string[];
  officePhone: string;
}

function toAmountOrNull(value: number | string | null | undefined): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) ? n : null;
}

function formatMoney(amount: number): string {
  return `$${amount.toFixed(2)}`;
}

function safeTechnicianName(raw: string | null | undefined): string | null {
  if (!raw) return null;
  return (TECHNICIAN_ROSTER as readonly string[]).includes(raw) ? raw : null;
}

function isCanonicalStatus(raw: string): raw is CanonicalOrderStatus {
  return (CANONICAL_ORDER_STATUSES as readonly string[]).includes(raw);
}

function safeEqualText(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

/** Exact normalized order_number lookup only; no fuzzy or partial matching. */
export async function findOrderByNumber(orderNumber: string): Promise<OrderRow | null> {
  const normalized = normalizeOrderId(orderNumber);
  if (!/^TW-\d{1,10}$/.test(normalized)) return null;

  const { data, error } = await getSupabaseAdmin()
    .from("orders")
    .select("*")
    .eq("order_number", normalized)
    .maybeSingle();

  if (error) {
    throw new Error(`findOrderByNumber failed: ${error.message}`);
  }
  return (data as OrderRow | null) ?? null;
}

/**
 * Pure identity verification (DOMAIN_RULES 5.1):
 * - When phone_normalized exists: require exact last 4 digits. Email NEVER substitutes.
 * - Only when phone is absent: require matching normalized email. Phone last-4 cannot substitute
 *   when there is no phone on file, and missing phone never matches.
 */
export function verifyOrderIdentity(
  order: Pick<OrderRow, "phone_normalized" | "email">,
  credentials: { phoneLast4?: string | null; email?: string | null },
): boolean {
  const storedLast4 = lastFourOf(order.phone_normalized);
  if (storedLast4) {
    const suppliedLast4 = normalizePhoneLast4(credentials.phoneLast4);
    if (!suppliedLast4) return false;
    return safeEqualText(suppliedLast4, storedLast4);
  }

  const suppliedEmail = normalizeEmail(credentials.email).email;
  const storedEmail = order.email ? normalizeEmail(order.email).email : null;
  if (!suppliedEmail || !storedEmail) return false;
  return safeEqualText(suppliedEmail, storedEmail);
}

/** Strict allowlist DTO: never includes internal_notes, phone, email, address or raw row fields. */
export function toCustomerSafeOrder(order: OrderRow): CustomerSafeOrder {
  return {
    orderNumber: order.order_number,
    status: isCanonicalStatus(order.status) ? order.status : (order.status as CanonicalOrderStatus),
    appliance: order.appliance ?? null,
    issue: typeof order.issue === "string" && order.issue.trim() ? order.issue.trim().slice(0, 200) : null,
    scheduledDate: order.scheduled_date ?? null,
    timeWindow: order.time_window ?? null,
    technician: safeTechnicianName(order.technician),
    zone: order.zone === "A" || order.zone === "B" ? order.zone : null,
    totalAmount: toAmountOrNull(order.total_amount),
    paid: typeof order.paid === "boolean" ? order.paid : null,
  };
}

/**
 * Deterministic customer-facing status facts per DOMAIN_RULES 5.3 / section 6 and CORE_CHECKLIST 2.10.
 * Never reads internal_notes. Handles NULL amounts/paid without treating them as 0/unpaid.
 */
export function getOrderStatusMessageData(
  order: OrderRow,
  businessDateISO: string = getBusinessDateISO(),
): OrderStatusMessageData {
  const technician = safeTechnicianName(order.technician);
  const totalAmount = toAmountOrNull(order.total_amount);
  const paid = typeof order.paid === "boolean" ? order.paid : null;

  if (!isCanonicalStatus(order.status)) {
    return {
      status: order.status,
      summary: "This order's status cannot be confirmed reliably from our records.",
      isStale: false,
      confirmedVisitDate: null,
      timeWindow: null,
      technicianName: null,
      technicianAssigned: false,
      canGiveNewVisitDate: false,
      mustNotGiveVisitDate: true,
      paymentStatus: "not_applicable",
      paymentNote: null,
      details: [`Offer to have our office on ${OFFICE_PHONE} confirm the order status. Do not guess a status.`],
      warnings: ["Unrecognized status value in record; do not disclose internal data."],
      officePhone: OFFICE_PHONE,
    };
  }

  const status = order.status;

  if (status === "scheduled") {
    const storedDate = order.scheduled_date;
    const hasDate = Boolean(storedDate);
    const isStale = Boolean(storedDate && storedDate < businessDateISO);
    const warnings: string[] = [];
    const details: string[] = [];

    if (isStale) {
      warnings.push(
        `Stored scheduled_date ${storedDate} is in the past relative to business date ${businessDateISO} (stale snapshot). Report it strictly as the date currently on record and offer office confirmation (${OFFICE_PHONE}) for an updated date; never invent a new date.`,
      );
    } else if (!hasDate) {
      warnings.push(`No scheduled date is recorded on this order; do not invent one — offer office confirmation on ${OFFICE_PHONE}.`);
    }

    if (!technician) {
      details.push("No technician has been assigned yet. Never invent a technician name, and do not treat an unassigned order as proof that any slot is available.");
    }

    return {
      status,
      isStale,
      summary: hasDate
        ? `Stored scheduled date on record is ${storedDate}${order.time_window ? ` during window ${order.time_window}` : " (no time window recorded)"}${isStale ? " (this date is in the past and may be stale)" : ""}.`
        : "This order is marked as scheduled, with no scheduled date recorded on file.",
      confirmedVisitDate: storedDate,
      timeWindow: order.time_window ?? null,
      technicianName: technician,
      technicianAssigned: technician !== null,
      canGiveNewVisitDate: false,
      mustNotGiveVisitDate: false,
      paymentStatus: "not_applicable",
      paymentNote: null,
      details: [
        ...details,
        "Communicate the visit window only — never promise an exact arrival time. The technician calls about 30 minutes before arrival.",
      ],
      warnings,
      officePhone: OFFICE_PHONE,
    };
  }

  if (status === "in_progress") {
    return {
      status,
      summary: "Work on this order is currently in progress.",
      isStale: false,
      confirmedVisitDate: null,
      timeWindow: null,
      technicianName: technician,
      technicianAssigned: technician !== null,
      canGiveNewVisitDate: false,
      mustNotGiveVisitDate: true,
      paymentStatus: "not_applicable",
      paymentNote: null,
      details: ["Do not give an estimated completion date or invent a next visit date — none is confirmed by this record."],
      warnings: [
        "scheduled_date on the raw order record (if present) is the original appointment date, not a completion date.",
      ],
      officePhone: OFFICE_PHONE,
    };
  }

  if (status === "awaiting_parts") {
    return {
      status,
      summary:
        "This order is awaiting parts. Parts typically take 3 to 7 business days to arrive, and a new visit is scheduled only after the part arrives.",
      isStale: false,
      confirmedVisitDate: null,
      timeWindow: null,
      technicianName: technician,
      technicianAssigned: technician !== null,
      canGiveNewVisitDate: false,
      mustNotGiveVisitDate: true,
      paymentStatus: "not_applicable",
      paymentNote: null,
      details: [
        "The part is still pending; do not say or imply the part has arrived, even if several days have passed.",
        "Parts typically take 3–7 (3 to 7) business days, which is a typical delivery range, not a promised arrival date.",
        "A new visit is scheduled only after the part arrives. Never give a specific visit date or appointment window for the follow-up visit now.",
      ],
      warnings: [
        "Ignore any scheduled_date or time_window on the order record: it is NOT a confirmed next visit date while awaiting parts.",
        "Never repeat internal_notes about part orders or supplier details.",
      ],
      officePhone: OFFICE_PHONE,
    };
  }

  if (status === "completed") {
    let paymentStatus: PaymentStatusLabel = "unknown";
    let paymentNote: string;

    if (totalAmount !== null && paid === true) {
      paymentStatus = "paid";
      paymentNote = `Total on record is ${formatMoney(totalAmount)} and payment is recorded as paid.`;
    } else if (totalAmount !== null && paid === false) {
      paymentStatus = "unpaid";
      paymentNote = `Total on record is ${formatMoney(totalAmount)} and payment is marked as not yet paid.`;
    } else if (totalAmount !== null && paid === null) {
      paymentStatus = "unknown";
      paymentNote = `Total on record is ${formatMoney(totalAmount)}, but payment status is unknown (not recorded). Our office on ${OFFICE_PHONE} can confirm whether payment was received.`;
    } else if (totalAmount === null && paid === true) {
      paymentStatus = "paid";
      paymentNote = `Payment is recorded as received, but the total amount is not recorded on the order. Do not state $0 or guess an amount; our office on ${OFFICE_PHONE} can confirm the exact amount.`;
    } else if (totalAmount === null && paid === false) {
      paymentStatus = "unpaid";
      paymentNote = `Payment is marked as not yet paid, but no total amount is recorded on the order. Do not guess an amount owed; our office on ${OFFICE_PHONE} can confirm the amount.`;
    } else {
      paymentStatus = "unknown";
      paymentNote = `Order total and payment status are not recorded (unknown, not $0 and not confirmed unpaid). Our office on ${OFFICE_PHONE} can confirm.`;
    }

    return {
      status,
      summary: "This repair order is marked as completed.",
      isStale: false,
      confirmedVisitDate: null,
      timeWindow: null,
      technicianName: technician,
      technicianAssigned: technician !== null,
      canGiveNewVisitDate: false,
      mustNotGiveVisitDate: true,
      paymentStatus,
      paymentNote,
      details: [
        order.scheduled_date
          ? `Visit date on record: ${order.scheduled_date}. Only mention payment information exactly as stated in paymentNote.`
          : "Only mention payment information exactly as stated in paymentNote.",
      ],
      warnings: ["Never quote internal repair notes or internal technician notes."],
      officePhone: OFFICE_PHONE,
    };
  }

  // cancelled
  return {
    status: "cancelled",
    summary: "This order is cancelled.",
    isStale: false,
    confirmedVisitDate: null,
    timeWindow: null,
    technicianName: null,
    technicianAssigned: false,
    canGiveNewVisitDate: false,
    mustNotGiveVisitDate: true,
    paymentStatus: "not_applicable",
    paymentNote: null,
    details: [
      "Do not expose internal notes or assume whether a late cancellation fee was charged. For any cancellation fee questions, our office on (555) 010-0100 can confirm.",
    ],
    warnings: ["Never repeat internal_notes (such as fee notes) on cancelled orders."],
    officePhone: OFFICE_PHONE,
  };
}

/** Pure state transition for verification metadata stored on messages. Never stores secrets. */
export function applyVerificationResult(
  previous: OrderVerificationMetadata,
  outcome: "verified" | "failed" | "no_credentials",
  verifiedOrderNumber?: string,
): OrderVerificationMetadata {
  const nowIso = new Date().toISOString();

  // A locked conversation can never unlock, regardless of subsequent input.
  if (previous.locked || previous.failedAttempts >= MAX_FAILED_VERIFICATION_ATTEMPTS) {
    return {
      ...previous,
      failedAttempts: Math.max(previous.failedAttempts, MAX_FAILED_VERIFICATION_ATTEMPTS),
      locked: true,
      lastResult: "locked",
      updatedAt: nowIso,
    };
  }

  if (outcome === "no_credentials") {
    return { ...previous, updatedAt: nowIso };
  }

  if (outcome === "verified") {
    const ids = verifiedOrderNumber
      ? Array.from(new Set([...previous.verifiedOrderIds, verifiedOrderNumber])).slice(0, 100)
      : previous.verifiedOrderIds;
    return {
      ...previous,
      verifiedOrderIds: ids,
      lastResult: "verified",
      updatedAt: nowIso,
    };
  }

  const failedAttempts = previous.failedAttempts + 1;
  const locked = failedAttempts >= MAX_FAILED_VERIFICATION_ATTEMPTS;
  return {
    ...previous,
    failedAttempts,
    locked,
    lastResult: locked ? "locked" : "failed",
    updatedAt: nowIso,
  };
}

export type LookupOrderResult =
  | {
      verified: true;
      message: string;
      order: CustomerSafeOrder;
      statusInfo: OrderStatusMessageData;
      locked: boolean;
      failedAttemptsRemaining: number;
      credentialsProvided: true;
      state: OrderVerificationMetadata;
      persistState: true;
    }
  | {
      verified: false;
      message: string;
      locked: boolean;
      failedAttemptsRemaining: number;
      credentialsProvided: boolean;
      state: OrderVerificationMetadata;
      persistState: boolean;
    };

/**
 * Conversation-scoped verified lookup with 3-strike lock persisted in message metadata.
 * Does NOT write messages itself (returns next metadata state for chat pipeline / tool context
 * to persist on the assistant message), keeping all verification state in messages.metadata.
 */
export async function lookupOrderForConversation(params: {
  conversationId: string;
  orderNumber: string;
  phoneLast4?: string | null;
  email?: string | null;
  businessDateISO?: string;
  currentState?: OrderVerificationMetadata | null;
}): Promise<LookupOrderResult> {
  const prior =
    params.currentState ??
    (await getOrderVerificationMetadata(params.conversationId)) ??
    createInitialVerificationMetadata();

  if (prior.locked || prior.failedAttempts >= MAX_FAILED_VERIFICATION_ATTEMPTS) {
    const lockedState = applyVerificationResult(prior, "no_credentials");
    lockedState.lastResult = "locked";
    return {
      verified: false,
      message: ORDER_VERIFICATION_FAILED_MESSAGE,
      locked: true,
      failedAttemptsRemaining: 0,
      credentialsProvided: Boolean(params.phoneLast4?.trim() || params.email?.trim()),
      state: lockedState,
      persistState: false,
    };
  }

  const credentialsProvided = Boolean(
    (params.phoneLast4 && params.phoneLast4.trim()) || (params.email && params.email.trim()),
  );

  if (!credentialsProvided) {
    return {
      verified: false,
      message: ORDER_VERIFICATION_FAILED_MESSAGE,
      locked: false,
      failedAttemptsRemaining: MAX_FAILED_VERIFICATION_ATTEMPTS - prior.failedAttempts,
      credentialsProvided: false,
      state: prior,
      persistState: false,
    };
  }

  const order = await findOrderByNumber(params.orderNumber);
  const verified = order ? verifyOrderIdentity(order, params) : false;

  if (!verified || !order) {
    const nextState = applyVerificationResult(prior, "failed");
    return {
      verified: false,
      message: ORDER_VERIFICATION_FAILED_MESSAGE,
      locked: nextState.locked,
      failedAttemptsRemaining: Math.max(0, MAX_FAILED_VERIFICATION_ATTEMPTS - nextState.failedAttempts),
      credentialsProvided: true,
      state: nextState,
      persistState: true,
    };
  }

  const nextState = applyVerificationResult(prior, "verified", order.order_number);
  return {
    verified: true,
    message:
      "Identity verified. Share only fields from `order` and facts from `statusInfo`; never reveal internal notes, contact details or full address.",
    order: toCustomerSafeOrder(order),
    statusInfo: getOrderStatusMessageData(order, params.businessDateISO ?? getBusinessDateISO()),
    locked: nextState.locked,
    failedAttemptsRemaining: Math.max(0, MAX_FAILED_VERIFICATION_ATTEMPTS - nextState.failedAttempts),
    credentialsProvided: true,
    state: nextState,
    persistState: true,
  };
}

/** Convenience alias matching the tool/service name in CORE_CHECKLIST 2.6. */
export const lookupOrder = lookupOrderForConversation;
