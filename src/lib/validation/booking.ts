import { z } from "zod";
import { BOOKING_TYPES, BOOKING_WINDOWS, SUPPORTED_BOOKING_APPLIANCES } from "@/lib/domain/booking";
import { normalizeEmail, normalizePhone, normalizeOrderId } from "@/lib/domain/order-normalization";

const isoDateSchema = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date must be YYYY-MM-DD");

const phoneSchema = z.string().trim().min(7).max(30).refine((v) => {
  const n = normalizePhone(v);
  return !!n.phoneNormalized && n.phoneNormalized.length >= 7;
}, "A valid phone number is required");

const optionalEmailSchema = z.string().trim().max(200).optional().transform((v) => {
  const t = (v ?? "").trim();
  if (!t) return undefined;
  const n = normalizeEmail(t);
  if (n.invalid || !n.email) return undefined;
  return n.email;
});

export const bookingEligibilityInputSchema = z.object({
  appliance: z.string().trim().min(1).max(120),
  brand: z.string().trim().min(1).max(120).optional(),
  neighbourhood: z.string().trim().min(1).max(120),
});

export const checkAvailabilityInputSchema = z.object({
  appliance: z.string().trim().min(1).max(120),
  neighbourhood: z.string().trim().min(1).max(120),
  requestedDate: isoDateSchema,
  preferredWindow: z.enum(BOOKING_WINDOWS).optional(),
  bookingType: z.enum(BOOKING_TYPES).default("standard"),
});

export const createBookingInputSchema = z.object({
  customerName: z.string().trim().min(1).max(120),
  phone: phoneSchema,
  email: optionalEmailSchema,
  address: z.string().trim().min(5).max(300),
  neighbourhood: z.string().trim().min(1).max(120),
  appliance: z.string().trim().min(1).max(120),
  brand: z.string().trim().min(1).max(120),
  issue: z.string().trim().min(5).max(1000),
  requestedDate: isoDateSchema,
  preferredWindow: z.enum(BOOKING_WINDOWS),
  bookingType: z.enum(BOOKING_TYPES).default("standard"),
  sameDaySurchargeDisclosed: z.boolean().optional(),
  warrantyOrderNumber: z.string().trim().max(20).optional().transform((v) => v ? normalizeOrderId(v) : undefined),
  warrantySameFault: z.boolean().optional(),
  customerConfirmed: z.boolean(),
  idempotencyKey: z.string().trim().min(8).max(120),
});

export type BookingEligibilityInput = z.infer<typeof bookingEligibilityInputSchema>;
export type CheckAvailabilityInput = z.infer<typeof checkAvailabilityInputSchema>;
export type CreateBookingInput = z.infer<typeof createBookingInputSchema>;

export function normalizeBookingAppliance(value: string): string {
  const normalized = value.trim().toLowerCase().replace(/\s+/g, " ");
  const aliases: Record<string, (typeof SUPPORTED_BOOKING_APPLIANCES)[number]> = {
    "washing machines": "washing machine",
    "electric tumble dryer": "dryer",
    "electric tumble dryers": "dryer",
    "tumble dryer": "dryer",
    "tumble dryers": "dryer",
    "electric dryer": "dryer",
    "dishwashers": "dishwasher",
    "refrigerators": "refrigerator",
    "freezers": "freezer",
    "electric ovens": "electric oven",
    "electric cooktops": "electric cooktop",
    "built-in microwaves": "built-in microwave",
  };
  return aliases[normalized] ?? normalized;
}

export function isSupportedBookingAppliance(value: string): value is (typeof SUPPORTED_BOOKING_APPLIANCES)[number] {
  return (SUPPORTED_BOOKING_APPLIANCES as readonly string[]).includes(normalizeBookingAppliance(value));
}
