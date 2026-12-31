import { Container } from "@chakra-ui/react";
import { Chat } from "@/components/chat/chat";

export default function Home() {
  return (
    <Container maxW="3xl" py={{ base: 6, md: 10 }}>
      <Chat />
    </Container>
  );
}
