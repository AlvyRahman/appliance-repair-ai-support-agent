import { existsSync } from "node:fs";
import { generateText } from "ai";
import { google } from "@ai-sdk/google";
import { CHAT_MODEL } from "../src/lib/ai/models";

/**
 * Standalone Gemini connectivity check. Never prints the API key or .env.local contents.
 * Run from the project root: npm run test:gemini
 */
async function main() {
  const hasEnvLocal = existsSync(".env.local");
  if (hasEnvLocal) {
    const preset = { ...process.env };
    process.loadEnvFile(".env.local");
    for (const [key, value] of Object.entries(preset)) {
      if (value !== undefined) process.env[key] = value;
    }
  }

  const raw = process.env.GOOGLE_GENERATIVE_AI_API_KEY;
  console.log(`.env.local present: ${hasEnvLocal}`);
  if (!raw || raw.trim().length === 0) {
    console.log("RESULT: GOOGLE_GENERATIVE_AI_API_KEY is missing or empty in this process.");
    console.log("Check that the variable name is exactly GOOGLE_GENERATIVE_AI_API_KEY (no spaces, no 'export ').");
    process.exit(1);
  }

  const issues: string[] = [];
  if (raw !== raw.trim()) issues.push("has leading/trailing whitespace");
  if (
    (raw.startsWith('"') && raw.endsWith('"')) ||
    (raw.startsWith("'") && raw.endsWith("'"))
  ) {
    issues.push("still wrapped in literal quotes (unexpected after dotenv parsing — check for extra quotes)");
  }
  console.log(
    `Key loaded: yes (length ${raw.length} chars${issues.length ? `, WARNING: ${issues.join(", ")}` : ", format looks clean"})`,
  );
  console.log(`Testing model: ${CHAT_MODEL}`);

  try {
    const { text } = await generateText({
      model: google(CHAT_MODEL),
      prompt: 'Reply with exactly the word: OK',
      maxOutputTokens: 20,
    });
    console.log(`RESULT: SUCCESS — model replied: "${text.trim()}"`);
    return;
  } catch (err) {
    const e = err as { name?: string; statusCode?: number; message?: string };
    console.log("RESULT: MODEL CALL FAILED");
    console.log(`  error name:     ${e?.name ?? "Error"}`);
    console.log(`  HTTP status:    ${e?.statusCode ?? "(none — network/config error before HTTP response)"}`);
    console.log(`  message:        ${e?.message ?? String(err)}`);
  }

  // Also list a few model IDs this key can actually call with generateContent (key sent in header, never printed).
  try {
    const res = await fetch("https://generativelanguage.googleapis.com/v1beta/models?pageSize=100", {
      headers: { "x-goog-api-key": raw.trim() },
    });
    const body = (await res.json()) as {
      models?: Array<{ name?: string; supportedGenerationMethods?: string[] }>;
      error?: { message?: string };
    };
    if (res.ok && body.models) {
      const chatModels = body.models
        .filter((m) => m.supportedGenerationMethods?.includes("generateContent"))
        .map((m) => m.name?.replace(/^models\//, ""))
        .filter((n): n is string => Boolean(n) && /flash/i.test(n as string));
      console.log(`  Flash models your key CAN call (${chatModels.length}): ${chatModels.join(", ")}`);
    } else {
      console.log(`  Listing models also failed (HTTP ${res.status}): ${body.error?.message ?? "unknown"}`);
    }
  } catch (listErr) {
    console.log(`  Could not list models (network issue?): ${listErr instanceof Error ? listErr.message : String(listErr)}`);
  }

  process.exit(1);
}

main().catch((err) => {
  console.error("Unexpected test error:", err instanceof Error ? err.message : err);
  process.exit(1);
});
