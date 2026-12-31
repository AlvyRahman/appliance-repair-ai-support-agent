import { Container, Heading, Text, VStack } from "@chakra-ui/react";

export default function Home() {
  return (
    <Container maxW="2xl" py={16}>
      <VStack align="start" gap={4}>
        <Heading as="h1" size="2xl">
          Tidewell Appliance Repair
        </Heading>
        <Text color="fg.muted">Customer support chat coming soon.</Text>
      </VStack>
    </Container>
  );
}
