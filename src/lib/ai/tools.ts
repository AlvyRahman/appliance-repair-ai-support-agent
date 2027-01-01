import "server-only";

import { tool } from "ai";
import { z } from "zod";
import { getRelevantKnowledge, buildKnowledgeContext } from "@/lib/rag/knowledge-service";
import { lookupOrderForConversation } from "@/lib/services/order-service";
import { createHandoffForConversation } from "@/lib/services/handoff-service";
import { checkServiceEligibility, checkAvailability, createBookingForConversation } from "@/lib/services/booking-service";
import { bookingEligibilityInputSchema, checkAvailabilityInputSchema, createBookingInputSchema } from "@/lib/validation/booking";
import { getBusinessDateISO } from "@/lib/business-clock";
import type { OrderVerificationMetadata } from "@/lib/validation/order";
import { lookupOrderToolInputSchema } from "@/lib/validation/order";
import { createHandoffInputSchema, HANDOFF_CONFIRMATION_MESSAGE } from "@/lib/validation/handoff";
import {
  createTraceId,
  logPipelineEvent,
  safeErrorLogFields,
  type PipelineLogEvent,
} from "@/lib/logging/structured-log";

export interface EvidenceSource {
  chunk_id: number;
  source_file: string;
  section: string | null;
  similarity?: number;
}

export interface ToolOutcome {
  name: string;
  outcome: "success" | "no_evidence" | "verified" | "failed" | "locked" | "error" | "created" | "rejected" | "not_available" | "confirmation_required";
  summary: string;
  durationMs?: number;
}

export interface TurnCollector {
  traceId: string;
  evidenceStatus: "supported" | "partial" | "no_evidence";
  sources: EvidenceSource[];
  toolResults: ToolOutcome[];
  verificationState: OrderVerificationMetadata | null;
  recordSource(source: EvidenceSource, returnedText?: string): void;
  recordToolResult(
    result: ToolOutcome,
    diagnostics?: Pick<PipelineLogEvent, "errorName" | "errorCode" | "statusCode" | "reasonCode" | "resultCount">,
  ): void;
  setVerificationState(state: OrderVerificationMetadata): void;
}

export function createTurnCollector(
  initialVerificationState: OrderVerificationMetadata | null = null,
  traceId = createTraceId(),
): TurnCollector {
  const sources: EvidenceSource[] = [];
  const sourceKeys = new Set<string>();
  const toolResults: ToolOutcome[] = [];
  let verificationState = initialVerificationState;
  let evidenceStatus: TurnCollector["evidenceStatus"] = "no_evidence";

  return {
    traceId,
    get evidenceStatus() {
      return evidenceStatus;
    },
    sources,
    toolResults,
    get verificationState() {
      return verificationState;
    },
    recordSource(source, returnedText) {
      const key = `${source.chunk_id}:${source.source_file}:${source.section ?? ""}`;
      if (sourceKeys.has(key)) return;
      sourceKeys.add(key);
      sources.push(source);
      evidenceStatus = "supported";
      logPipelineEvent({
        traceId,
        stage: "retrieval",
        outcome: "chunk_retrieved",
        chunkIds: [source.chunk_id],
        scores: source.similarity === undefined ? undefined : [source.similarity],
        sourceFile: source.source_file,
        section: source.section,
        returnedText,
      });
    },
    recordToolResult(result, diagnostics) {
      toolResults.push(result);
      logPipelineEvent({
        traceId,
        stage: "tool",
        level: result.outcome === "error"
          ? "error"
          : result.outcome === "rejected" || result.outcome === "not_available"
            ? "warn"
            : "info",
        toolName: result.name,
        outcome: result.outcome,
        durationMs: result.durationMs,
        ...diagnostics,
      });
      if (result.outcome === "success" || result.outcome === "verified" || result.outcome === "created") {
        if (evidenceStatus === "no_evidence") evidenceStatus = "supported";
      } else if (result.outcome === "no_evidence") {
        if (evidenceStatus !== "supported") evidenceStatus = "no_evidence";
      } else if (result.outcome === "error") {
        evidenceStatus = evidenceStatus === "supported" ? "partial" : "no_evidence";
      }
      // failed/locked leave status as-is (no fabricated evidence)
    },
    setVerificationState(state) {
      verificationState = state;
    },
  };
}

export function buildEvidenceMetadata(collector: TurnCollector) {
  if (collector.toolResults.length === 0 && collector.sources.length === 0) return undefined;
  const reason = collector.toolResults.map((t) => `${t.name}:${t.outcome}`).join(", ");
  return {
    evidence: {
      status: collector.evidenceStatus,
      reason,
      sources: collector.sources,
      tool_results: collector.toolResults,
    },
  };
}

export function buildSupportTools(params: {
  conversationId: string;
  collector: TurnCollector;
}) {
  const { conversationId, collector } = params;

  return {
    checkServiceEligibility: tool({
      description: "Check whether appliance, brand and neighbourhood are eligible for Tidewell booking (supported appliance/brand and active Zone A/B service area). Always call before promising eligibility.",
      inputSchema: bookingEligibilityInputSchema,
      execute: async (input) => {
        const startedAt = Date.now();
        try {
          const r = await checkServiceEligibility(input);
          collector.recordToolResult({ name: "checkServiceEligibility", outcome: r.eligible ? "success" : "rejected", summary: r.eligible ? "Service eligibility passed." : `Not eligible: ${r.reasons.length} issue(s).`, durationMs: Date.now() - startedAt });
          return r;
        } catch (error) {
          collector.recordToolResult(
            { name: "checkServiceEligibility", outcome: "error", summary: "Eligibility check failed safely.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return { eligible: false, reasons: ["Eligibility check is temporarily unavailable. Please try again or call (555) 010-0100."], normalized: { appliance: input.appliance, neighbourhood: input.neighbourhood } };
        }
      },
    }),

    checkAvailability: tool({
      description: "Check slot availability (technician coverage, work schedule, closures, capacity from confirmed bookings and future scheduled orders, and TW-1069 reservation). Returns requested slot results and alternative slots actually available.",
      inputSchema: checkAvailabilityInputSchema,
      execute: async (input) => {
        const startedAt = Date.now();
        try {
          const r = await checkAvailability(input);
          collector.recordToolResult({ name: "checkAvailability", outcome: r.availableSlots.length > 0 ? "success" : "not_available", summary: r.availableSlots.length > 0 ? `Found ${r.availableSlots.length} available slot(s).` : "Requested slot unavailable.", durationMs: Date.now() - startedAt });
          return r;
        } catch (error) {
          collector.recordToolResult(
            { name: "checkAvailability", outcome: "error", summary: "Availability check failed safely.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return { eligible: false, reasons: ["Availability check is temporarily unavailable. Please try again or call (555) 010-0100."], requested: input, availableSlots: [], alternatives: [] };
        }
      },
    }),

    createBooking: tool({
      description: "Create a booking ONLY after customer confirms all booking details and eligibility/availability checks pass. Persists atomically with idempotency key. Never call before customerConfirmed=true. Returns booking confirmation or reasons + available alternatives.",
      inputSchema: createBookingInputSchema,
      execute: async (input) => {
        const startedAt = Date.now();
        try {
          const r = await createBookingForConversation({ conversationId, input });
          if (r.ok) {
            collector.recordToolResult(
              { name: "createBooking", outcome: "created", summary: `Booking ${r.booking.bookingId} ${r.booking.wasExisting ? "already existed" : "created"} (${r.booking.bookingType}).`, durationMs: Date.now() - startedAt },
              { resultCount: 1 },
            );
            return r;
          }
          collector.recordToolResult(
            { name: "createBooking", outcome: r.error === "confirmation_required" ? "confirmation_required" : "rejected", summary: `Booking not created: ${r.error}`, durationMs: Date.now() - startedAt },
            { reasonCode: r.error },
          );
          return r;
        } catch (error) {
          collector.recordToolResult(
            { name: "createBooking", outcome: "error", summary: "Booking creation failed safely.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return { ok: false, error: "booking_failed", reasons: ["Booking could not be completed safely. Please try again or call (555) 010-0100."] };
        }
      },
    }),

    searchKnowledgeBase: tool({
      description:
        "Search Tidewell's active customer-facing knowledge (DOMAIN_RULES single source of truth) for pricing, policy, service area, appliance eligibility, safety, scheduling, and warranty facts. Use before answering factual policy/pricing/eligibility questions.",
      inputSchema: z.object({
        query: z.string().min(1).max(500).describe("Natural language question or keywords to search for"),
      }),
      execute: async ({ query }) => {
        const startedAt = Date.now();
        try {
          const result = await getRelevantKnowledge(query, {
            matchCount: 5,
            traceId: collector.traceId,
          });
          if (result.status === "no_evidence") {
            collector.recordToolResult(
              { name: "searchKnowledgeBase", outcome: "no_evidence", summary: "No relevant active customer-facing evidence found.", durationMs: Date.now() - startedAt },
              { resultCount: 0 },
            );
            return {
              status: "no_evidence" as const,
              message: "No relevant active customer-facing Tidewell documents were found for this question.",
              chunks: [],
            };
          }
          for (const c of result.chunks) {
            collector.recordSource(
              { chunk_id: c.chunkId, source_file: c.sourceFile, section: c.section, similarity: c.similarity },
              c.content,
            );
          }
          collector.recordToolResult(
            { name: "searchKnowledgeBase", outcome: "success", summary: `Retrieved ${result.chunks.length} chunk(s).`, durationMs: Date.now() - startedAt },
            { resultCount: result.chunks.length },
          );
          return {
            status: "supported" as const,
            context: buildKnowledgeContext(result.chunks),
            sources: result.chunks.map((c) => ({ chunk_id: c.chunkId, source_file: c.sourceFile, section: c.section, effective_date: c.effectiveDate, similarity: c.similarity })),
          };
        } catch (error) {
          collector.recordToolResult(
            { name: "searchKnowledgeBase", outcome: "error", summary: "Knowledge search failed safely.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return {
            status: "no_evidence" as const,
            message: "Knowledge search is temporarily unavailable. Do not guess; direct the customer to the office on (555) 010-0100.",
            chunks: [],
          };
        }
      },
    }),

    lookupOrder: tool({
      description:
        "Look up a Tidewell order after identity verification. Requires orderNumber and last 4 phone digits when a phone is on file; email only when no phone is on file. Never reveals whether an order exists on failure. Locked after 3 failed attempts in the conversation.",
      inputSchema: lookupOrderToolInputSchema,
      execute: async ({ orderNumber, phoneLast4, email }) => {
        const startedAt = Date.now();
        try {
          const result = await lookupOrderForConversation({
            conversationId,
            orderNumber,
            phoneLast4,
            email,
            businessDateISO: getBusinessDateISO(),
            currentState: collector.verificationState,
          });
          if (result.persistState) collector.setVerificationState(result.state);
          if (result.verified) {
            collector.recordToolResult({ name: "lookupOrder", outcome: "verified", summary: `Verified order ${result.order.orderNumber} (${result.order.status}).`, durationMs: Date.now() - startedAt });
            return {
              verified: true,
              message: result.message,
              order: result.order,
              statusInfo: result.statusInfo,
              locked: result.locked,
              failedAttemptsRemaining: result.failedAttemptsRemaining,
            };
          }
          collector.recordToolResult({
            name: "lookupOrder",
            outcome: result.locked ? "locked" : "failed",
            summary: result.locked ? "Verification locked after failed attempts." : "Verification failed (generic).",
            durationMs: Date.now() - startedAt,
          });
          return {
            verified: false,
            message: result.message,
            locked: result.locked,
            failedAttemptsRemaining: result.failedAttemptsRemaining,
          };
        } catch (error) {
          collector.recordToolResult(
            { name: "lookupOrder", outcome: "error", summary: "Order lookup failed safely.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return {
            verified: false,
            message: "I couldn't verify those order details right now. Please try again, or call our office on (555) 010-0100 for help.",
            locked: false,
            failedAttemptsRemaining: 0,
          };
        }
      },
    }),

    createHandoff: tool({
      description:
        "Create a human handoff for the office team and mark the conversation handed off. Call ONLY after the customer has provided name and phone number or email, and you have a clear reason/summary. Use for: person requested, technician complaint, injury/damage, legal/press, unanswered question you cannot resolve from docs/tools, upset customer, refund request, cancel/reschedule request, data request, Care sign-up, Dunmore/Ashby warranty claim, or safety/data conflict.",
      inputSchema: createHandoffInputSchema,
      execute: async (input) => {
        const startedAt = Date.now();
        try {
          const result = await createHandoffForConversation(conversationId, input);
          collector.recordToolResult({ name: "createHandoff", outcome: "created", summary: `Handoff created (${result.reasonCode}).`, durationMs: Date.now() - startedAt });
          return {
            created: true,
            ...result,
            officePhone: "(555) 010-0100",
          };
        } catch (error) {
          collector.recordToolResult(
            { name: "createHandoff", outcome: "error", summary: "Handoff creation failed.", durationMs: Date.now() - startedAt },
            safeErrorLogFields(error),
          );
          return {
            created: false,
            message: "I couldn't pass this to the office team right now. Please call (555) 010-0100 for help.",
            confirmationMessage: HANDOFF_CONFIRMATION_MESSAGE,
            error: "handoff_failed",
          };
        }
      },
    }),
  };
}
