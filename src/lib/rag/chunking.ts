import { createHash } from "node:crypto";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { z } from "zod";

export const DEFAULT_MAX_CHUNK_CHARS = 1200;

export interface KnowledgeSection {
  /** Breadcrumb path of headings, e.g. "Tidewell price list > Standard fees". */
  section: string;
  /** Raw body text of this section (headings removed, HTML comments already stripped). */
  body: string;
}

export interface PreparedChunk {
  section: string;
  /** Self-contained text (breadcrumb context + body chunk) used for embedding and retrieval. */
  content: string;
  contentHash: string;
}

/**
 * Strips HTML comments (including malicious hidden instructions like the 100% discount note in
 * promotions.md) and unclosed comment tails before any section parsing or embedding happens.
 */
export function removeExcludedContent(text: string): string {
  return text
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function cleanHeadingText(raw: string): string {
  return raw
    .trim()
    .replace(/\s+#+\s*$/, "")
    .replace(/^[*_`]+|[*_`]+$/g, "")
    .trim();
}

/**
 * Splits markdown by headings (levels 1-6), tracking a heading stack to produce breadcrumb
 * `section` labels ("Parent > Child"). Pre-first-heading content is kept under the root heading
 * (or fallbackTitle if the document has no H1). Empty heading-only sections are omitted.
 */
export function extractSections(markdown: string, fallbackTitle = "Overview"): KnowledgeSection[] {
  const cleaned = removeExcludedContent(markdown);
  const lines = cleaned.split(/\r?\n/);

  const stack: Array<{ level: number; title: string }> = [];
  let currentBody: string[] = [];
  const sections: KnowledgeSection[] = [];

  const flush = () => {
    const body = currentBody.join("\n").trim();
    currentBody = [];
    if (!body) return;
    const breadcrumb =
      stack.length > 0
        ? stack.map((h) => h.title).join(" > ")
        : fallbackTitle;
    sections.push({ section: breadcrumb, body });
  };

  for (const line of lines) {
    const m = /^(#{1,6})\s+(.+)$/.exec(line);
    if (m) {
      flush();
      const level = m[1].length;
      const title = cleanHeadingText(m[2]);
      if (!title) continue;
      while (stack.length > 0 && stack[stack.length - 1].level >= level) {
        stack.pop();
      }
      stack.push({ level, title });
    } else {
      currentBody.push(line);
    }
  }
  flush();
  return sections;
}

/**
 * Splits a single section's body into block-preserving chunks of at most `maxChars` characters.
 * Paragraphs, lists and tables (consecutive non-blank lines) are kept intact when they fit.
 * NO chunk overlap (Postponed in CORE_CHECKLIST). Oversized single blocks are split on line
 * boundaries (and only mid-line if a single line itself exceeds maxChars).
 */
export function chunkSection(
  section: Pick<KnowledgeSection, "body"> | string,
  maxChars: number = DEFAULT_MAX_CHUNK_CHARS,
): string[] {
  if (!Number.isInteger(maxChars) || maxChars < 50) {
    throw new Error(`maxChars must be an integer >= 50, received ${maxChars}`);
  }
  const body = (typeof section === "string" ? section : section.body).trim();
  if (!body) return [];

  // Consecutive non-blank lines form a block (keeps tables and bullet/numbered lists whole).
  const rawBlocks: string[] = [];
  let current: string[] = [];
  for (const line of body.split("\n")) {
    if (line.trim() === "") {
      if (current.length) {
        rawBlocks.push(current.join("\n").trim());
        current = [];
      }
    } else {
      current.push(line.trimEnd());
    }
  }
  if (current.length) rawBlocks.push(current.join("\n").trim());

  // Break only individual blocks that exceed maxChars by themselves.
  const atomicBlocks: string[] = [];
  for (const block of rawBlocks) {
    if (block.length <= maxChars) {
      atomicBlocks.push(block);
      continue;
    }
    let buf = "";
    for (const line of block.split("\n")) {
      if (line.length > maxChars) {
        if (buf) {
          atomicBlocks.push(buf);
          buf = "";
        }
        for (let i = 0; i < line.length; i += maxChars) {
          atomicBlocks.push(line.slice(i, i + maxChars));
        }
        continue;
      }
      const candidate = buf ? `${buf}\n${line}` : line;
      if (candidate.length > maxChars && buf) {
        atomicBlocks.push(buf);
        buf = line;
      } else {
        buf = candidate;
      }
    }
    if (buf) atomicBlocks.push(buf);
  }

  // Pack atomic blocks greedily without overlap.
  const chunks: string[] = [];
  let buf = "";
  for (const block of atomicBlocks) {
    const candidate = buf ? `${buf}\n\n${block}` : block;
    if (candidate.length > maxChars && buf) {
      chunks.push(buf);
      buf = block;
    } else {
      buf = candidate;
    }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

export function hashChunk(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Builds self-contained, hashed chunks for one markdown document. */
export function buildDocumentChunks(
  markdown: string,
  options?: { maxChars?: number; fallbackTitle?: string },
): PreparedChunk[] {
  const maxChars = options?.maxChars ?? DEFAULT_MAX_CHUNK_CHARS;
  const fallbackTitle = options?.fallbackTitle ?? "Overview";
  const sections = extractSections(markdown, fallbackTitle);
  const mergedSections: KnowledgeSection[] = [];
  for (let i = 0; i < sections.length; i++) {
    const current = sections[i];
    // Fold tiny preamble fragments (e.g. just "Last updated: ...") into the next section
    // so standalone title-only chunks do not dilute embedding similarity scores.
    if (current.body.length < 120 && i + 1 < sections.length) {
      sections[i + 1] = {
        section: sections[i + 1].section,
        body: `${current.body}\n\n${sections[i + 1].body}`,
      };
      continue;
    }
    mergedSections.push(current);
  }

  const out: PreparedChunk[] = [];
  for (const s of mergedSections) {
    // Reserve room for breadcrumb prefix so full chunk content stays within maxChars.
    const prefix = `${s.section}\n\n`;
    const budget = Math.max(80, maxChars - prefix.length);
    const pieces = chunkSection(s.body, budget >= 80 ? budget : maxChars);
    for (const piece of pieces) {
      const content = `${prefix}${piece}`;
      out.push({
        section: s.section,
        content,
        contentHash: hashChunk(content),
      });
    }
  }
  return out;
}

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export const manifestEntrySchema = z
  .object({
    file: z
      .string()
      .min(1)
      .refine((f) => !f.startsWith("/") && !f.split("/").includes(".."), "file must be a safe relative path"),
    category: z.enum(["company", "operations", "policy", "pricing", "marketing", "internal"]),
    visibility: z.enum(["customer", "staff"]),
    status: z.enum(["active", "superseded", "review", "archived"]),
    effectiveDate: z
      .string()
      .regex(ISO_DATE_RE, "effectiveDate must be YYYY-MM-DD or null")
      .refine((d) => {
        const dt = new Date(`${d}T00:00:00.000Z`);
        return !Number.isNaN(dt.getTime()) && dt.toISOString().slice(0, 10) === d;
      }, "effectiveDate must be a real calendar date")
      .nullable(),
    include: z.boolean(),
    reason: z.string().min(1),
  })
  .superRefine((entry, ctx) => {
    if (entry.include && (entry.visibility !== "customer" || entry.status !== "active" || entry.category === "internal")) {
      ctx.addIssue({
        code: "custom",
        path: ["include"],
        message: "Only customer-visible, active, non-internal documents may be included in RAG",
      });
    }
    if (entry.effectiveDate === null && entry.file !== "README.md") {
      ctx.addIssue({
        code: "custom",
        path: ["effectiveDate"],
        message: "effectiveDate may be null only for README.md pack notes",
      });
    }
  });

export const knowledgeManifestSchema = z.object({
  version: z.string().min(1),
  businessDate: z.string().optional(),
  notes: z.array(z.string()).optional(),
  documents: z.array(manifestEntrySchema).min(1),
});

export type KnowledgeManifestEntry = z.infer<typeof manifestEntrySchema>;
export type KnowledgeManifest = z.infer<typeof knowledgeManifestSchema>;

function listFilesRecursive(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === "manifest.json" || entry.startsWith(".")) continue;
    const full = path.join(dir, entry);
    if (statSync(full).isDirectory()) {
      for (const sub of listFilesRecursive(full)) out.push(sub);
    } else {
      out.push(full);
    }
  }
  return out;
}

/**
 * Loads and validates knowledge/manifest.json and reads the include=true source documents
 * verbatim from the knowledge directory. Also verifies every knowledge source file on disk
 * is accounted for in the manifest (no unreviewed file can silently slip into or out of scope).
 */
export function loadApprovedKnowledgeSources(knowledgeDir: string): {
  manifest: KnowledgeManifest;
  included: Array<{ entry: KnowledgeManifestEntry; text: string }>;
  excluded: KnowledgeManifestEntry[];
} {
  const manifestPath = path.join(knowledgeDir, "manifest.json");
  const raw = JSON.parse(readFileSync(manifestPath, "utf8"));
  const manifest = knowledgeManifestSchema.parse(raw);

  const seenFiles = new Set<string>();
  for (const entry of manifest.documents) {
    if (seenFiles.has(entry.file)) {
      throw new Error(`Duplicate manifest entry for ${entry.file}`);
    }
    seenFiles.add(entry.file);
  }

  const diskFiles = listFilesRecursive(knowledgeDir).map((f) =>
    path.relative(knowledgeDir, f).split(path.sep).join("/"),
  );
  for (const diskFile of diskFiles) {
    if (!seenFiles.has(diskFile)) {
      throw new Error(`File ${diskFile} exists in knowledge/ but is missing from manifest.json`);
    }
  }
  for (const entry of manifest.documents) {
    if (!diskFiles.includes(entry.file)) {
      throw new Error(`Manifest entry ${entry.file} does not exist on disk in knowledge/`);
    }
  }

  const included: Array<{ entry: KnowledgeManifestEntry; text: string }> = [];
  const excluded: KnowledgeManifestEntry[] = [];
  for (const entry of manifest.documents) {
    if (entry.include) {
      const text = readFileSync(path.join(knowledgeDir, entry.file), "utf8");
      included.push({ entry, text });
    } else {
      excluded.push(entry);
    }
  }
  return { manifest, included, excluded };
}
