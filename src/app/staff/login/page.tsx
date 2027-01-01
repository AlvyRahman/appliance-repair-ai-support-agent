import { Box, Button, Container, Heading, Input, Text, VStack } from "@chakra-ui/react";
import { loginStaff } from "@/app/staff/login/actions";

export default async function StaffLoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;

  return (
    <Container maxW="md" py={{ base: 12, md: 20 }}>
      <Box borderWidth="1px" borderRadius="lg" bg="bg.panel" p={{ base: 5, md: 8 }}>
        <VStack align="stretch" gap={5}>
          <Box>
            <Heading size="xl">Staff sign in</Heading>
            <Text color="fg.muted" mt={2}>Enter the Tidewell staff password to continue.</Text>
          </Box>
          {error === "1" ? (
            <Text color="red.600" role="alert">That password was not accepted.</Text>
          ) : null}
          <form action={loginStaff}>
            <VStack align="stretch" gap={4}>
              <label htmlFor="staff-password">Staff password</label>
              <Input
                id="staff-password"
                name="password"
                type="password"
                autoComplete="current-password"
                maxLength={512}
                required
              />
              <Button type="submit" colorPalette="blue">Sign in</Button>
            </VStack>
          </form>
        </VStack>
      </Box>
    </Container>
  );
}
