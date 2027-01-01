import Link from "next/link";
import { Box, Heading, Text, VStack } from "@chakra-ui/react";
import { listStaffHandoffs } from "@/lib/services/staff-service";

function formatTimestamp(value: string): string {
  return new Intl.DateTimeFormat("en", {
    dateStyle: "medium",
    timeStyle: "short",
  }).format(new Date(value));
}

export default async function StaffHandoffsPage() {
  const handoffs = await listStaffHandoffs();

  return (
    <VStack align="stretch" gap={5}>
      <Box>
        <Heading size="xl">Human handoffs</Heading>
        <Text color="fg.muted" mt={1}>{handoffs.length} total</Text>
      </Box>
      {handoffs.length === 0 ? (
        <Text color="fg.muted">No conversations have been handed off.</Text>
      ) : (
        <Box overflowX="auto" borderWidth="1px" borderRadius="lg" bg="bg.panel">
          <table className="staff-table">
            <thead>
              <tr><th>Time</th><th>Reason</th><th>Summary</th><th>Status</th><th>Transcript</th></tr>
            </thead>
            <tbody>
              {handoffs.map((handoff) => (
                <tr key={handoff.id}>
                  <td>{formatTimestamp(handoff.created_at)}</td>
                  <td>
                    <strong>{handoff.reason_code.replaceAll("_", " ")}</strong>
                    <br />{handoff.reason}
                  </td>
                  <td>{handoff.summary}</td>
                  <td>{handoff.status.replace("_", " ")}</td>
                  <td><Link href={`/staff/conversations/${handoff.conversation_id}`}>Open transcript</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </Box>
      )}
    </VStack>
  );
}
