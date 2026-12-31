import { z } from "zod";

export const DEFAULT_CHAT_MAX_MESSAGE_LENGTH = 2000;

export function buildChatRequestSchema(maxLength: number = DEFAULT_CHAT_MAX_MESSAGE_LENGTH) {
  return z.object({
    message: z
      .string()
      .trim()
      .min(1, "Message must not be empty")
      .max(maxLength, `Message must be ${maxLength} characters or fewer`),
    conversationId: z.uuid("conversationId must be a valid UUID").optional(),
  });
}

export const chatRequestSchema = buildChatRequestSchema();
export type ChatRequest = z.infer<typeof chatRequestSchema>;

/** Validates incoming /api/chat body (IMPLEMENTATION_CHECKLIST 7.3). */
export function parseChatRequest(
  body: unknown,
  maxLength: number = DEFAULT_CHAT_MAX_MESSAGE_LENGTH,
) {
  return buildChatRequestSchema(maxLength).safeParse(body);
}
