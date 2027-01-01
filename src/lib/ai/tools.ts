import "server-only";

import { tool } from "ai";
import { z } from "zod";
import { getRelevantKnowledge, buildKnowledgeContext } from "@/lib/rag/knowledge-service";
import { lookupOrderForConversation } from "@/lib/services/order-service";
import { createHandoffForConversation } from "@/lib/services/handoff-service";
import { getBusinessDateISO } from "@/lib/business-clock";
import type { OrderVerificationMetadata } from "@/lib/validation/order";
import { lookupOrderToolInputSchema } from "@/lib/validation/order";
import { createHandoffInputSchema, HANDOFF_CONFIRMATION_MESSAGE } from "@/lib/validation/handoff";

export interface EvidenceSource {
  chunk_id: number;
  source_file: string;
  section: string | null;
}

export interface ToolOutcome {
  name: string;
  outcome: "success" | "no_evidence" | "verified" | "failed" | "locked" | "error" | "created";
  summary: string;
}

export interface TurnCollector {
  evidenceStatus: "supported" | "partial" | "no_evidence";
  sources: EvidenceSource[];
  toolResults: ToolOutcome[];
  verificationState: OrderVerificationMetadata | null;
  recordSource(source: EvidenceSource): void;
  recordToolResult(result: ToolOutcome): void;
  setVerificationState(state: OrderVerificationMetadata): void;
}

export function createTurnCollector(initialVerificationState: OrderVerificationMetadata | null = null): TurnCollector {
  const sources: EvidenceSource[] = [];
  const sourceKeys = new Set<string>();
  const toolResults: ToolOutcome[] = [];
  let verificationState = initialVerificationState;
  let evidenceStatus: TurnCollector["evidenceStatus"] = "no_evidence";

  return {
    get evidenceStatus() {
      return evidenceStatus;
    },
    sources,
    toolResults,
    get verificationState() {
      return verificationState;
    },
    recordSource(source) {
      const key = `${source.chunk_id}:${source.source_file}:${source.section ?? ""}`;
      if (sourceKeys.has(key)) return;
      sourceKeys.add(key);
      sources.push(source);
      evidenceStatus = "supported";
    },
    recordToolResult(result) {
      toolResults.push(result);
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
    searchKnowledgeBase: tool({
      description:
        "Search Tidewell's active customer-facing knowledge (DOMAIN_RULES single source of truth) for pricing, policy, service area, appliance eligibility, safety, scheduling, and warranty facts. Use before answering factual policy/pricing/eligibility questions.",
      inputSchema: z.object({
        query: z.string().min(1).max(500).describe("Natural language question or keywords to search for"),
      }),
      execute: async ({ query }) => {
        try {
          const result = await getRelevantKnowledge(query, { matchCount: 5 });
          if (result.status === "no_evidence") {
            collector.recordToolResult({ name: "searchKnowledgeBase", outcome: "no_evidence", summary: "No relevant active customer-facing evidence found." });
            return {
              status: "no_evidence" as const,
              message: "No relevant active customer-facing Tidewell documents were found for this question.",
              chunks: [],
            };
          }
          for (const c of result.chunks) {
            collector.recordSource({ chunk_id: c.chunkId, source_file: c.sourceFile, section: c.section });
          }
          collector.recordToolResult({ name: "searchKnowledgeBase", outcome: "success", summary: `Retrieved ${result.chunks.length} chunk(s).` });
          return {
            status: "supported" as const,
            context: buildKnowledgeContext(result.chunks),
            sources: result.chunks.map((c) => ({ chunk_id: c.chunkId, source_file: c.sourceFile, section: c.section, effective_date: c.effectiveDate, similarity: c.similarity })),
          };
        } catch {
          collector.recordToolResult({ name: "searchKnowledgeBase", outcome: "error", summary: "Knowledge search failed safely." });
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
            collector.recordToolResult({ name: "lookupOrder", outcome: "verified", summary: `Verified order ${result.order.orderNumber} (${result.order.status}).` });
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
          });
          return {
            verified: false,
            message: result.message,
            locked: result.locked,
            failedAttemptsRemaining: result.failedAttemptsRemaining,
          };
        } catch {
          collector.recordToolResult({ name: "lookupOrder", outcome: "error", summary: "Order lookup failed safely." });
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
        try {
          const result = await createHandoffForConversation(conversationId, input);
          collector.recordToolResult({ name: "createHandoff", outcome: "created", summary: `Handoff created (${result.reasonCode}).` });
          return {
            created: true,
            ...result,
            officePhone: "(555) 010-0100",
          };
        } catch {
          collector.recordToolResult({ name: "createHandoff", outcome: "error", summary: "Handoff creation failed." });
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
