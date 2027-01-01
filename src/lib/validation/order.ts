import { z } from "zod";

/** Order lookup tool/service arguments (DOMAIN_RULES 5.1). Service re-validates independently. */
export const orderLookupSchema = z.object({
  orderNumber: z
    .string()
    .trim()
    .min(1, "Order number is required")
    .max(40, "Order number is too long")
    .regex(/^TW-\d{4}$/i, "Order number must look like TW-1234"),
  phoneLast4: z
    .string()
    .trim()
    .regex(/^\d{4}$/, "phoneLast4 must be exactly four digits")
    .optional(),
  email: z.string().trim().max(200).email("email must be a valid email address").optional(),
});

export type OrderLookupInput = z.infer<typeof orderLookupSchema>;

/** Lenient transport schema for the LLM tool wrapper; strict validation runs in order-service. */
export const lookupOrderToolInputSchema = z.object({
  orderNumber: z
    .string()
    .describe("Tidewell order number, e.g. TW-1042")
    .min(1)
    .max(64),
  phoneLast4: z
    .string()
    .max(40)
    .optional()
    .describe("Last four digits of the phone number on the order (four digits only). Required whenever the order has a phone on file."),
  email: z
    .string()
    .max(200)
    .optional()
    .describe("Email address on the order. Only accepted by the backend when the order has NO phone number on file."),
});

export const MAX_FAILED_VERIFICATION_ATTEMPTS = 3;

/** Persisted on messages.metadata.order_verification. Never contains last-4 digits or emails. */
export const orderVerificationMetadataSchema = z.object({
  failedAttempts: z.number().int().min(0).max(1000),
  locked: z.boolean(),
  verifiedOrderIds: z.array(z.string().max(40)).max(100),
  lastResult: z.enum(["none", "verified", "failed", "locked"]),
  updatedAt: z.string(),
});

export type OrderVerificationMetadata = z.infer<typeof orderVerificationMetadataSchema>;

export function createInitialVerificationMetadata(): OrderVerificationMetadata {
  return {
    failedAttempts: 0,
    locked: false,
    verifiedOrderIds: [],
    lastResult: "none",
    updatedAt: new Date().toISOString(),
  };
}

/** Normalizes stored JSON safely; legacy or malformed values fall back to defaults (never unlocks). */
export function parseStoredVerificationMetadata(raw: unknown): OrderVerificationMetadata {
  const parsed = orderVerificationMetadataSchema.safeParse(raw);
  if (parsed.success) return parsed.data;
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const failedAttempts =
      typeof obj.failedAttempts === "number" && Number.isFinite(obj.failedAttempts)
        ? Math.max(0, Math.floor(obj.failedAttempts))
        : 0;
    return {
      failedAttempts,
      locked: Boolean(obj.locked) || failedAttempts >= MAX_FAILED_VERIFICATION_ATTEMPTS,
      verifiedOrderIds: Array.isArray(obj.verifiedOrderIds)
        ? obj.verifiedOrderIds.filter((x): x is string => typeof x === "string").slice(0, 100)
        : [],
      lastResult:
        obj.lastResult === "verified" || obj.lastResult === "failed" || obj.lastResult === "locked"
          ? obj.lastResult
          : "none",
      updatedAt: typeof obj.updatedAt === "string" ? obj.updatedAt : new Date(0).toISOString(),
    };
  }
  return createInitialVerificationMetadata();
}
