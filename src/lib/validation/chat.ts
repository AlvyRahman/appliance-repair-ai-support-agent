import { z } from "zod";

// Basic chat request validation. Message length cap and rate limiting are CORE_CHECKLIST item 10.
export const chatRequestSchema = z.object({
  message: z.string().trim().min(1, "Message must not be empty"),
  conversationId: z.uuid("conversationId must be a valid UUID").optional(),
});

export type ChatRequest = z.infer<typeof chatRequestSchema>;
