"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import {
  Box,
  Button,
  HStack,
  Heading,
  Input,
  Text,
  VStack,
} from "@chakra-ui/react";

import { DEFAULT_CHAT_MAX_MESSAGE_LENGTH } from "@/lib/validation/chat";

interface ChatBubble {
  id: string;
  role: "user" | "assistant";
  content: string;
}

export function Chat() {
  const [messages, setMessages] = useState<ChatBubble[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [input, setInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, isSending]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || isSending) return;

    const optimisticId = crypto.randomUUID();
    setError(null);
    setInput("");
    setMessages((prev) => [...prev, { id: optimisticId, role: "user", content: text }]);
    setIsSending(true);

    let safeServerError: string | null = null;
    try {
      const res = await fetch("/api/chat", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          message: text,
          ...(conversationId ? { conversationId } : {}),
        }),
      });
      const data = (await res.json().catch(() => null)) as {
        conversationId?: string;
        message?: string;
        error?: string;
      } | null;

      if (!res.ok || !data?.message || !data.conversationId) {
        safeServerError = typeof data?.error === "string" ? data.error : null;
        throw new Error(safeServerError || "Request failed");
      }

      setConversationId(data.conversationId);
      setMessages((prev) => [
        ...prev,
        { id: crypto.randomUUID(), role: "assistant", content: data.message! },
      ]);
    } catch {
      // Remove the unsent optimistic bubble and restore the draft so the user can retry.
      setMessages((prev) => prev.filter((m) => m.id !== optimisticId));
      setInput(text);
      setError(safeServerError ?? "Could not send your message. Please try again.");
    } finally {
      setIsSending(false);
    }
  }

  function handleNewChat() {
    if (isSending) return;
    setMessages([]);
    setConversationId(null);
    setInput("");
    setError(null);
  }

  return (
    <VStack align="stretch" gap={4}>
      <HStack justify="space-between" align="start" wrap="wrap" gap={3}>
        <Box>
          <Heading size="2xl" as="h1">
            Tidewell Appliance Repair
          </Heading>
          <Text color="fg.muted" mt={1}>
            Customer support chat — ask us a question below.
          </Text>
        </Box>
        <Button
          size="sm"
          variant="outline"
          onClick={handleNewChat}
          disabled={isSending}
          type="button"
        >
          New chat
        </Button>
      </HStack>

      <Box
        borderWidth="1px"
        borderColor="border"
        borderRadius="lg"
        bg="bg.panel"
        p={4}
        minH="340px"
        maxH="60vh"
        overflowY="auto"
      >
        {messages.length === 0 ? (
          <Text color="fg.muted">No messages yet. Send a message to start a conversation.</Text>
        ) : null}

        <VStack align="stretch" gap={3}>
          {messages.map((m) => (
            <Box
              key={m.id}
              data-role={m.role}
              alignSelf={m.role === "user" ? "flex-end" : "flex-start"}
              maxW="85%"
              bg={m.role === "user" ? "blue.500" : "bg.subtle"}
              color={m.role === "user" ? "white" : "fg"}
              px={4}
              py={2.5}
              borderRadius="lg"
              whiteSpace="pre-wrap"
            >
              {m.content}
            </Box>
          ))}

          {isSending ? (
            <Box
              data-role="pending"
              alignSelf="flex-start"
              bg="bg.subtle"
              color="fg.muted"
              px={4}
              py={2.5}
              borderRadius="lg"
            >
              Assistant is typing…
            </Box>
          ) : null}
        </VStack>
        <div ref={bottomRef} />
      </Box>

      {error ? (
        <Text color="red.500" role="alert">
          {error}
        </Text>
      ) : null}

      <form onSubmit={handleSubmit} style={{ width: "100%" }}>
        <VStack align="stretch" gap={1}>
          <HStack gap={2} align="stretch">
            <Input
              flex={1}
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type your message…"
              aria-label="Chat message"
              size="lg"
              maxLength={DEFAULT_CHAT_MAX_MESSAGE_LENGTH}
              disabled={isSending}
            />
            <Button
              type="submit"
              colorPalette="blue"
              size="lg"
              disabled={isSending || input.trim().length === 0}
            >
              Send
            </Button>
          </HStack>
          <Text fontSize="xs" color="fg.muted" textAlign="right">
            {input.length}/{DEFAULT_CHAT_MAX_MESSAGE_LENGTH}
          </Text>
        </VStack>
      </form>
    </VStack>
  );
}
