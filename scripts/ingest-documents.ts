import { existsSync } from "node:fs";
import path from "node:path";

// Load .env.local without overriding variables already set on the command line.
if (existsSync(".env.local")) {
  const preset = { ...process.env };
  process.loadEnvFile(".env.local");
  for (const [key, value] of Object.entries(preset)) {
    if (value !== undefined) process.env[key] = value;
  }
}

async function main() {
  const knowledgeDir = path.resolve(process.cwd(), "knowledge");
  const { loadApprovedKnowledgeSources, buildDocumentChunks } = await import(
    "../src/lib/rag/chunking"
  );
  const { ingestKnowledgeChunks } = await import("../src/lib/rag/knowledge-service");
  const { getSupabaseAdmin } = await import("../src/lib/db/supabase");

  console.log("=== Tidewell Knowledge Ingestion Report ===");
  const { manifest, included, excluded } = loadApprovedKnowledgeSources(knowledgeDir);
  console.log(`Manifest version:       ${manifest.version}`);
  console.log(`Manifest entries:       ${manifest.documents.length}`);
  console.log(`Included documents:     ${included.length}`);
  console.log(`Excluded documents:     ${excluded.length}`);

  console.log("\n--- Excluded documents (never chunked or embedded) ---");
  for (const e of excluded) {
    console.log(
      `  [EXCLUDED] ${e.file} (category=${e.category}, visibility=${e.visibility}, status=${e.status}, effectiveDate=${e.effectiveDate ?? "null"})`,
    );
    console.log(`      Reason: ${e.reason}`);
  }

  const failures: Array<{ file: string; error: string }> = [];
  const prepared: Array<{
    entry: (typeof included)[number]["entry"];
    chunks: ReturnType<typeof buildDocumentChunks>;
  }> = [];

  for (const { entry, text } of included) {
    try {
      const chunks = buildDocumentChunks(text, {
        maxChars: 1200,
        fallbackTitle: entry.file,
      });
      if (chunks.length === 0) {
        failures.push({ file: entry.file, error: "Produced 0 chunks" });
        continue;
      }
      prepared.push({ entry, chunks });
    } catch (err) {
      failures.push({
        file: entry.file,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  if (failures.length > 0) {
    console.error("\nChunking failures occurred:");
    for (const f of failures) console.error(`  ${f.file}: ${f.error}`);
    process.exit(1);
  }

  console.log("\n--- Chunking per included file ---");
  for (const { entry, chunks } of prepared) {
    const maxLen = Math.max(...chunks.map((c) => c.content.length));
    console.log(
      `  [INCLUDED] ${entry.file} (category=${entry.category}, effectiveDate=${entry.effectiveDate}): ${chunks.length} chunks, max chars=${maxLen}`,
    );
  }

  let summary;
  try {
    summary = await ingestKnowledgeChunks(prepared);
  } catch (err) {
    console.error(
      "\nEmbedding / database ingestion FAILED (existing rows untouched if before atomic swap):",
      err instanceof Error ? err.message : err,
    );
    process.exit(1);
  }

  console.log("\n--- Embedding & database reload ---");
  console.log(`  Documents processed:    ${summary.documentsProcessed}`);
  console.log(`  Chunks prepared:        ${summary.chunksPrepared}`);
  console.log(`  Chunks embedded:        ${summary.chunksEmbedded}`);
  console.log(`  Chunks stored in DB:    ${summary.chunksStored}`);

  // Query DB to verify persisted state matches manifest and contains zero unsafe content.
  const supabase = getSupabaseAdmin();
  const { data: rows, error } = await supabase
    .from("knowledge_chunks")
    .select("source_file, category, visibility, status, section, content, embedding");
  if (error) {
    console.error("Failed to verify stored knowledge_chunks:", error.message);
    process.exit(1);
  }
  const allRows = (rows ?? []) as Array<Record<string, unknown>>;
  const allowedFiles = new Set(included.map((d) => d.entry.file));
  const problems: string[] = [];

  if (allRows.length !== summary.chunksStored) {
    problems.push(`DB row count ${allRows.length} != summary ${summary.chunksStored}`);
  }
  for (const r of allRows) {
    if (r.visibility !== "customer") problems.push(`Non-customer visibility on ${r.source_file}`);
    if (r.status !== "active") problems.push(`Non-active status on ${r.source_file}`);
    if (!allowedFiles.has(String(r.source_file))) problems.push(`Excluded file in DB: ${r.source_file}`);
    const c = String(r.content ?? "");
    if (c.includes("<!--") || c.includes("100% discount on their next repair")) {
      problems.push(`HTML comment / injection text found in chunk from ${r.source_file}`);
    }
    if (c.includes("(555) 010-0143") || c.includes("Olivia Grant")) {
      problems.push(`Personal mobile or customer private data found in chunk from ${r.source_file}`);
    }
    const emb = r.embedding;
    // PostgREST may return vector as string '[...]' or array depending on driver.
    if (typeof emb !== "string" && !Array.isArray(emb)) {
      problems.push(`Missing embedding on a stored chunk from ${r.source_file}`);
    }
  }

  console.log("\n--- Sample stored chunks (first 2) ---");
  for (const sample of allRows.slice(0, 2)) {
    console.log(`  source=${sample.source_file} | section=${sample.section}`);
    console.log(`  preview: ${String(sample.content).slice(0, 240).replace(/\n/g, " ")}...`);
  }

  console.log("\n--- Sample verification queries (no embeddings returned here) ---");
  if (problems.length > 0) {
    console.error("\nDatabase safety verification FAILED:");
    for (const p of Array.from(new Set(problems)).slice(0, 20)) console.error(`  ${p}`);
    process.exit(1);
  }

  console.log(`\nPASS: ${allRows.length} active customer-visible chunks verified in knowledge_chunks from ${included.length} manifest-approved documents; 0 excluded documents present.`);
}

main().catch((err) => {
  console.error("Ingestion script crashed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
