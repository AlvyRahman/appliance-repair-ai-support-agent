/**
 * Pure deterministic relevance filtering layered on top of pgvector cosine similarity.
 *
 * Why two signals: on a compact document set (~35 chunks), pure cosine scores for unrelated
 * queries mentioning generic domain words ("iphone screen replacement price" -> 0.597) can
 * overlap with genuine policy questions. Combining cosine >= minSimilarity with at least one
 * query-specific content token appearing in the passage cleanly rejects off-topic questions
 * while keeping genuine policy/price/warranty/area questions.
 */

const STOPWORDS = new Set([
  "a", "an", "the", "is", "are", "was", "were", "be", "been", "do", "does", "did", "can",
  "could", "will", "would", "should", "may", "might", "must", "i", "you", "we", "they", "my",
  "our", "your", "it", "this", "that", "these", "those", "me", "us", "to", "of", "for", "in",
  "on", "at", "by", "with", "from", "and", "or", "not", "no", "what", "how", "much", "many",
  "long", "when", "where", "why", "who", "which", "if", "about", "tell", "know", "please",
  "have", "has", "had", "get", "got", "any", "there", "here", "their", "them", "he", "she",
  "his", "her", "out", "up", "down", "some", "more", "so", "as", "all", "also", "only", "just",
  "am", "im", "im", "its", "it's", "don't", "cant", "can't", "isnt", "isn't",
]);

// Domain-generic words that appear across many documents; never sufficient ALONE to prove
// a passage answers a specific question (e.g. "iphone screen replacement price").
const GENERIC_DOMAIN_WORDS = new Set([
  "price", "prices", "pricing", "cost", "costs", "fee", "fees", "charge", "charges",
  "repair", "repairs", "service", "services", "visit", "visits", "tidewell", "order",
  "orders", "appliance", "appliances", "fix", "fixing", "company", "customer", "support",
  "book", "booking", "bookings", "policy", "list", "standard", "information", "details",
  "work", "working", "take", "time", "day", "days", "week", "weeks", "month", "months",
  "year", "years", "pay", "payment", "use", "used", "using", "need", "want", "like",
  "one", "two", "available", "current", "new", "replace", "replacement",
]);

export function tokenizeWords(text: string): string[] {
  return text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
}

export function tokensMatch(a: string, b: string): boolean {
  if (a === b) return true;
  // Simple plural equivalence for short tokens (car != care, part == parts).
  if (a.length >= 3 && b === `${a}s`) return true;
  if (b.length >= 3 && a === `${b}s`) return true;
  // Prefix-stem match for longer words (cancelling~cancelled, covered~coverage, diagnostic~diagnostics).
  if (a.length >= 5 && b.length >= 5) {
    return a.slice(0, 5) === b.slice(0, 5);
  }
  return false;
}

function tokenSetMatchesAny(chunkTokens: string[], queryTokens: string[]): boolean {
  if (queryTokens.length === 0) return true;
  for (const qt of queryTokens) {
    for (const ct of chunkTokens) {
      if (tokensMatch(qt, ct)) return true;
    }
  }
  return false;
}

/** Returns the specific query tokens that should appear in evidence for this query. */
export function extractSpecificQueryTokens(query: string): {
  specific: string[];
  fallbackContent: string[];
  queryHasContentWords: boolean;
} {
  const contentTokens = Array.from(
    new Set(tokenizeWords(query).filter((t) => !STOPWORDS.has(t) && t.length >= 2)),
  );
  const specific = contentTokens.filter((t) => !GENERIC_DOMAIN_WORDS.has(t));
  return {
    specific,
    fallbackContent: contentTokens,
    queryHasContentWords: contentTokens.length > 0,
  };
}

/**
 * Returns true when the retrieved passage plausibly supports answering `query`.
 * Non-English / purely numeric / symbol-only queries (no ASCII content tokens) defer to cosine score.
 */
export function chunkSupportsQuery(query: string, chunkText: string): boolean {
  const { specific, fallbackContent, queryHasContentWords } = extractSpecificQueryTokens(query);
  if (!queryHasContentWords) return true; // e.g. "TW-1042" or "?" -> cosine threshold governs
  const chunkTokens = tokenizeWords(chunkText);
  if (specific.length > 0) {
    return tokenSetMatchesAny(chunkTokens, specific);
  }
  return tokenSetMatchesAny(chunkTokens, fallbackContent);
}
