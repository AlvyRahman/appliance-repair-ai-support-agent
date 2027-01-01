import { notFound } from "next/navigation";
import { Box, Heading, Text, VStack } from "@chakra-ui/react";
import { getStaffConversationTranscript } from "@/lib/services/staff-service";
import type { MessageRow } from "@/lib/services/conversation-service";

type EvidenceView = {
  status: string;
  sources: Array<{ sourceFile: string; section: string | null }>;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function getEvidence(message: MessageRow): EvidenceView | null {
  const evidence = isRecord(message.metadata) && isRecord(message.metadata.evidence)
    ? message.metadata.evidence
    : null;
  if (!evidence) return null;

  const seenSources = new Set<string>();
  const sources = Array.isArray(evidence.sources)
    ? evidence.sources.flatMap((source): EvidenceView["sources"] => {
        if (!isRecord(source)) return [];
        if (
          typeof source.source_file !== "string" ||
          !(typeof source.section === "string" || source.section === null)
        ) return [];
        const key = `${source.source_file}\u0000${source.section ?? ""}`;
        if (seenSources.has(key)) return [];
        seenSources.add(key);
        return [{ sourceFile: source.source_file, section: source.section }];
      })
    : [];

  return {
    status: typeof evidence.status === "string" ? evidence.status : "unknown",
    sources,
  };
}

function getPipelineTraceId(message: MessageRow): string | null {
  if (!isRecord(message.metadata)) return null;
  return typeof message.metadata.pipeline_trace_id === "string"
    ? message.metadata.pipeline_trace_id
    : null;
}

function MessagePipelineTrace({ message }: { message: MessageRow }) {
  const traceId = getPipelineTraceId(message);
  if (!traceId) return null;

  return (
    <Text fontSize="xs" color="fg.muted" mt={2}>
      Pipeline trace: <code>{traceId}</code>
    </Text>
  );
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
      {evidence.sources.length > 0 ? (
        <Box mt={3}>
          <Text fontSize="sm" fontWeight="semibold">Retrieved Documents</Text>
          <ul>
            {evidence.sources.map((source) => (
              <li key={`${source.sourceFile}:${source.section ?? ""}`}>
                {source.sourceFile}{source.section ? ` — ${source.section}` : ""}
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
          <MessagePipelineTrace message={message} />
          {message.role === "assistant" ? <MessageEvidence message={message} /> : null}
        </Box>
      ))}
    </VStack>
  );
}
