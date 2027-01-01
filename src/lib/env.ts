import "server-only";

import { z } from "zod";

const supabaseEnvSchema = z.object({
  NEXT_PUBLIC_SUPABASE_URL: z.url(),
  NEXT_PUBLIC_SUPABASE_ANON_KEY: z.string().min(1),
  SUPABASE_SERVICE_ROLE_KEY: z.string().min(1),
});

const modelEnvSchema = z.object({
  GOOGLE_GENERATIVE_AI_API_KEY: z.string().min(1),
});

const businessClockEnvSchema = z.object({
  BUSINESS_TIMEZONE: z
    .string()
    .min(1)
    .refine((tz) => {
      try {
        new Intl.DateTimeFormat("en-US", { timeZone: tz });
        return true;
      } catch {
        return false;
      }
    }, "Must be a valid IANA timezone")
    .default("UTC"),
  BUSINESS_DATE: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Must be YYYY-MM-DD")
    .refine((value) => {
      const time = Date.parse(`${value}T00:00:00.000Z`);
      return !Number.isNaN(time) && new Date(time).toISOString().slice(0, 10) === value;
    }, "Must be a valid calendar date")
    .default("2026-12-01"),
  BUSINESS_TIME: z
    .string()
    .regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Must be HH:mm in 24-hour format")
    .default("09:00"),
});

const conversationCookieEnvSchema = z.object({
  CONVERSATION_COOKIE_SECRET: z
    .string()
    .min(32, "Must be at least 32 characters (generate with `openssl rand -hex 32`)"),
});

const staffEnvSchema = z.object({
  STAFF_LOGIN_PASSWORD: z.string().min(16, "Must be at least 16 characters"),
  STAFF_SESSION_SECRET: z
    .string()
    .min(32, "Must be at least 32 characters (generate with `openssl rand -hex 32`)"),
});

function positiveIntWithDefault(defaultValue: number) {
  return z.preprocess(
    (value) => (value === undefined || value === "" ? undefined : Number(value)),
    z.number().int().positive().default(defaultValue),
  );
}

const chatLimitEnvSchema = z.object({
  CHAT_MAX_MESSAGE_LENGTH: positiveIntWithDefault(2000),
  CHAT_RATE_LIMIT_IP_MAX: positiveIntWithDefault(40),
  CHAT_RATE_LIMIT_CONVERSATION_MAX: positiveIntWithDefault(20),
  CHAT_RATE_LIMIT_WINDOW_MINUTES: positiveIntWithDefault(10),
});

export type SupabaseServerEnv = z.infer<typeof supabaseEnvSchema>;
export type ModelEnv = z.infer<typeof modelEnvSchema>;
export type BusinessClockEnv = z.infer<typeof businessClockEnvSchema>;
export type ConversationCookieEnv = z.infer<typeof conversationCookieEnvSchema>;
export type StaffEnv = z.infer<typeof staffEnvSchema>;
export type ChatLimitEnv = z.infer<typeof chatLimitEnvSchema>;

function parseOrThrow<T>(schema: z.ZodType<T>, source: NodeJS.ProcessEnv, label: string): T {
  const parsed = schema.safeParse(source);
  if (!parsed.success) {
    const details = parsed.error.issues
      .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
      .join("; ");
    throw new Error(`Invalid ${label} environment variables: ${details}`);
  }
  return parsed.data;
}

export function getSupabaseServerEnv(): SupabaseServerEnv {
  return parseOrThrow(supabaseEnvSchema, process.env, "Supabase");
}

export function getModelEnv(): ModelEnv {
  return parseOrThrow(modelEnvSchema, process.env, "model");
}

export function getBusinessClockEnv(): BusinessClockEnv {
  return parseOrThrow(businessClockEnvSchema, process.env, "business clock");
}

export function getConversationCookieEnv(): ConversationCookieEnv {
  return parseOrThrow(conversationCookieEnvSchema, process.env, "conversation cookie");
}

export function getConversationCookieSecret(): string {
  return getConversationCookieEnv().CONVERSATION_COOKIE_SECRET;
}

export function getStaffEnv(): StaffEnv {
  return parseOrThrow(staffEnvSchema, process.env, "staff");
}

export function getChatLimitEnv(): ChatLimitEnv {
  return parseOrThrow(chatLimitEnvSchema, process.env, "chat limit");
}

/** Validates all required server-only environment variables at once. */
export function validateServerEnv(): SupabaseServerEnv &
  ModelEnv &
  BusinessClockEnv &
  ConversationCookieEnv &
  ChatLimitEnv {
  return {
    ...getSupabaseServerEnv(),
    ...getModelEnv(),
    ...getBusinessClockEnv(),
    ...getConversationCookieEnv(),
    ...getChatLimitEnv(),
  };
}
