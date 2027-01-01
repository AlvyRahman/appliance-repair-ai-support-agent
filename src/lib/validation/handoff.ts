import { z } from "zod";
import { normalizeEmail, normalizePhone } from "@/lib/domain/order-normalization";

export const HANDOFF_REASON_CODES = [
  "person_requested",
  "technician_complaint",
  "injury_or_damage",
  "legal_or_press",
  "unanswered_question",
  "upset_customer",
  "refund_request",
  "cancel_or_reschedule",
  "data_request",
  "care_signup",
  "dunmore_ashby_warranty",
  "safety_or_data_conflict",
] as const;

export type HandoffReasonCode = (typeof HANDOFF_REASON_CODES)[number];

const contactSchema = z
  .string()
  .trim()
  .min(1)
  .max(200)
  .refine((value) => {
    const email = normalizeEmail(value);
    if (!email.invalid && email.email) return true;
    const phone = normalizePhone(value);
    return !!phone.phoneNormalized && phone.phoneNormalized.length >= 7;
  }, "Provide a phone number or email address");

export const createHandoffInputSchema = z.object({
  reasonCode: z.enum(HANDOFF_REASON_CODES),
  reason: z.string().trim().min(3).max(200),
  summary: z.string().trim().min(10).max(2000),
  customerName: z.string().trim().min(1).max(120),
  customerContact: contactSchema,
});

export type CreateHandoffInput = z.infer<typeof createHandoffInputSchema>;

export const HANDOFF_CONFIRMATION_MESSAGE =
  "Thanks — I’ve passed this to our office team. They’ll follow up within 1 business day. " +
  "If it’s urgent, please call (555) 010-0100.";

export function isHandoffTriggerReason(code: string): code is HandoffReasonCode {
  return (HANDOFF_REASON_CODES as readonly string[]).includes(code);
}
