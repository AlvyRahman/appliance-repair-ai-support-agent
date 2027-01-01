import Link from "next/link";
import { Box, Heading, Text, VStack } from "@chakra-ui/react";
import { listStaffConversations } from "@/lib/services/staff-service";

function formatTimestamp(value: string | null): string {
  if (!value) return "No messages yet";
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default async function StaffConversationsPage() {
  const conversations = await listStaffConversations();

  return (
    <VStack align="stretch" gap={5}>
      <Box>
        <Heading size="xl">Conversations</Heading>
        <Text color="fg.muted" mt={1}>{conversations.length} total</Text>
      </Box>
      {conversations.length === 0 ? (
        <Text color="fg.muted">No conversations have been recorded.</Text>
      ) : (
        <Box overflowX="auto" borderWidth="1px" borderRadius="lg" bg="bg.panel">
          <table className="staff-table">
            <thead>
              <tr><th>Customer</th><th>Status</th><th>Last activity</th><th>Conversation</th></tr>
            </thead>
            <tbody>
              {conversations.map((conversation) => (
                <tr key={conversation.id}>
                  <td>{conversation.customer_name || conversation.customer_contact || "Customer"}</td>
                  <td>{conversation.status.replace("_", " ")}</td>
                  <td>{formatTimestamp(conversation.last_message_at)}</td>
                  <td><Link href={`/staff/conversations/${conversation.id}`}>Open transcript</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Box>
      )}
    </VStack>
  );
}
