import { notFound } from "next/navigation";
import { Box, Heading, Text, VStack } from "@chakra-ui/react";
import { getStaffConversationTranscript } from "@/lib/services/staff-service";
import type { MessageRow } from "@/lib/services/conversation-service";

type EvidenceView = {
  status: string;
  reason?: string;
  sources: Array<{ chunkId: number; sourceFile: string; section: string | null; similarity?: number }>;
  toolResults: Array<{ name: string; outcome: string; summary: string }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getEvidence(message: MessageRow): EvidenceView | null {
  const evidence = isRecord(message.metadata) && isRecord(message.metadata.evidence)
    ? message.metadata.evidence
    : null;
  if (!evidence) return null;

  const sources = Array.isArray(evidence.sources)
    ? evidence.sources.flatMap((source): EvidenceView["sources"] => {
        if (!isRecord(source)) return [];
        if (
          typeof source.chunk_id !== "number" ||
          typeof source.source_file !== "string" ||
          !(typeof source.section === "string" || source.section === null)
        ) return [];
        return [{
          chunkId: source.chunk_id,
          sourceFile: source.source_file,
          section: source.section,
          ...(typeof source.similarity === "number" ? { similarity: source.similarity } : {}),
        }];
      })
    : [];
  const toolResults = Array.isArray(evidence.tool_results)
    ? evidence.tool_results.flatMap((result): EvidenceView["toolResults"] => {
        if (
          !isRecord(result) ||
          typeof result.name !== "string" ||
          typeof result.outcome !== "string" ||
          typeof result.summary !== "string"
        ) return [];
        return [{ name: result.name, outcome: result.outcome, summary: result.summary }];
      })
    : [];

  return {
    status: typeof evidence.status === "string" ? evidence.status : "unknown",
    ...(typeof evidence.reason === "string" ? { reason: evidence.reason } : {}),
    sources,
    toolResults,
  };
}

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

function MessageEvidence({ message }: { message: MessageRow }) {
  const evidence = getEvidence(message);
  if (!evidence) return null;

  return (
    <details className="staff-evidence">
      <summary>Why this answer?</summary>
      <Text fontSize="sm" mt={2}>Evidence status: {evidence.status}</Text>
      {evidence.reason ? <Text fontSize="sm">Recorded basis: {evidence.reason}</Text> : null}
      {evidence.sources.length > 0 ? (
        <Box mt={3}>
          <Text fontSize="sm" fontWeight="semibold">Retrieved sources</Text>
          <ul>
            {evidence.sources.map((source) => (
              <li key={`${source.chunkId}:${source.sourceFile}`}>
                {source.sourceFile}{source.section ? ` — ${source.section}` : ""}
                {" "} (chunk {source.chunkId}
                {source.similarity !== undefined ? `, score ${source.similarity.toFixed(3)}` : ""})
              </li>
            ))}
          </ul>
        </Box>
      ) : null}
      {evidence.toolResults.length > 0 ? (
        <Box mt={3}>
          <Text fontSize="sm" fontWeight="semibold">Tool outcomes</Text>
          <ul>
            {evidence.toolResults.map((result, index) => (
              <li key={`${result.name}:${index}`}>
                <strong>{result.name}</strong> — {result.outcome}: {result.summary}
              </li>
            ))}
          </ul>
        </Box>
      ) : null}
    </details>
  );
}

export default async function StaffConversationPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { conversation, messages } = await getStaffConversationTranscript(id);
  if (!conversation) notFound();

  return (
    <VStack align="stretch" gap={5}>
      <Box>
        <Heading size="xl">Conversation transcript</Heading>
        <Text color="fg.muted" mt={1}>
          {conversation.customer_name || conversation.customer_contact || "Customer"} · {conversation.status.replace("_", " ")}
        </Text>
      </Box>
      {messages.length === 0 ? (
        <Text color="fg.muted">No messages were recorded.</Text>
      ) : messages.map((message) => (
        <Box
          key={message.id}
          borderWidth="1px"
          borderRadius="lg"
          bg="bg.panel"
          p={4}
          className={`staff-message staff-message-${message.role}`}
        >
          <Text fontWeight="semibold" textTransform="capitalize">{message.role}</Text>
          <Text fontSize="sm" color="fg.muted" mb={3}>{formatTimestamp(message.created_at)}</Text>
          <Text whiteSpace="pre-wrap" overflowWrap="anywhere">{message.content}</Text>
          {message.role === "assistant" ? <MessageEvidence message={message} /> : null}
        </Box>
      ))}
    </VStack>
  );
}
