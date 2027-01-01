import Link from "next/link";
import { Box, Button, Container, HStack, Heading, Text } from "@chakra-ui/react";
import { logoutStaff } from "@/app/staff/login/actions";

export function StaffShell({ children }: { children: React.ReactNode }) {
  return (
    <Box minH="100vh" bg="bg.subtle">
      <Box as="header" borderBottomWidth="1px" bg="bg.panel">
        <Container maxW="6xl" py={4}>
          <HStack justify="space-between" align="center" wrap="wrap" gap={4}>
            <Box>
              <Heading size="lg">Tidewell staff</Heading>
              <Text color="fg.muted" fontSize="sm">Conversation review</Text>
            </Box>
            <HStack as="nav" gap={4} wrap="wrap" aria-label="Staff navigation">
              <Link href="/staff">Conversations</Link>
              <Link href="/staff/handoffs">Handoffs</Link>
              <Link href="/staff/bookings">Bookings</Link>
              <form action={logoutStaff}>
                <Button type="submit" size="sm" variant="outline">Sign out</Button>
              </form>
            </HStack>
          </HStack>
        </Container>
      </Box>
      <Container maxW="6xl" py={{ base: 5, md: 8 }}>
        {children}
      </Container>
    </Box>
  );
}
