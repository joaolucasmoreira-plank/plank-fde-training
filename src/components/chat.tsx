"use client";

import { Chat as ChatState, useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import Link from "next/link";
import { useEffect, useMemo, useRef } from "react";

import { ChatInput } from "@/components/chat-input";
import { Message } from "@/components/message";
import { Button } from "@/components/ui/button";
import { chatErrorMessage, isNearBottom } from "@/lib/chat-view";
import { signInUrl } from "@/lib/auth-paths";
import { lastSignOut } from "@/lib/conversations";
import { replyLinks } from "@/lib/links";

const api = "/api/chat";
const transport = new DefaultChatTransport({ api });
const draftingTransport = new DefaultChatTransport({
  api,
  body: { drafts: true },
});

/**
 * One conversation with WorkBot through /api/chat, starting from `messages`.
 * It hands its messages to `onMessages` once each request ends (finished,
 * stopped or failed), not once per streamed chunk. It lives apart from the
 * component that shows it, so a reply goes on streaming into its own
 * conversation while another one is open. After a sign-out, in this tab or
 * another, it hands over nothing more: its messages were cleared. With
 * `drafts`, an admin can have it prepare tickets, which they send themselves.
 */
export function createChat({
  id,
  messages,
  onMessages,
  drafts = false,
}: {
  id: string;
  messages?: UIMessage[];
  onMessages: (messages: UIMessage[]) => void;
  drafts?: boolean;
}): ChatState<UIMessage> {
  const signOut = lastSignOut();
  return new ChatState({
    id,
    messages,
    transport: drafts ? draftingTransport : transport,
    onFinish: ({ messages }) => {
      if (lastSignOut() === signOut) onMessages(messages);
    },
  });
}

/**
 * Shows a conversation made by `createChat`. Key it by the conversation's
 * id, so switching conversations remounts it and one hook never holds two.
 * `path` is the page it sits on, where signing in again returns to.
 */
export function Chat({
  chat,
  assistant,
  path = "/chat",
}: {
  chat: ChatState<UIMessage>;
  /** What the assistant is called. */
  assistant: string;
  path?: string;
}) {
  const { messages, sendMessage, regenerate, status, stop, error, clearError } =
    useChat({
      chat,
      // At most about 20 renders a second while a reply streams, so a long
      // reply isn't re-parsed as Markdown on every chunk.
      throttle: 50,
    });
  // The same array until a link is added, so finished messages don't render
  // again with each chunk of a reply.
  const links = JSON.stringify(replyLinks(messages));
  const linksTo = useMemo<string[]>(() => JSON.parse(links), [links]);
  const list = useRef<HTMLDivElement>(null);
  // Whether the reader is at the end of the list, so new text keeps them
  // there. Scrolling up turns it off; scrolling back down turns it on.
  const following = useRef(true);

  useEffect(() => {
    const el = list.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages, status, error]);

  const busy = status === "submitted" || status === "streaming";
  const problem = error ? chatErrorMessage(error, assistant) : null;

  function send(text: string) {
    if (error) clearError();
    following.current = true;
    void sendMessage({ text });
  }

  // Asks for the last message's reply again, in place of one cut off partway.
  function retry() {
    following.current = true;
    void regenerate();
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      <div
        ref={list}
        onScroll={(event) => {
          following.current = isNearBottom(event.currentTarget);
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div
          role="log"
          aria-live="polite"
          aria-label="Conversation"
          className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-8 sm:px-6"
        >
          {messages.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              Ask {assistant} anything about your requests and policies.
            </p>
          ) : null}
          {messages.map((message, index) => (
            <Message
              key={message.id}
              message={message}
              linksTo={linksTo}
              live={busy && index === messages.length - 1}
            />
          ))}
          {status === "submitted" ? (
            <span
              role="status"
              aria-label={`${assistant} is thinking`}
              className="size-2.5 animate-pulse rounded-full bg-foreground/60"
            />
          ) : null}
          {problem ? (
            <div className="flex flex-wrap items-center gap-3">
              <p role="alert" className="text-sm text-destructive">
                {problem.text}
              </p>
              {problem.offer === "sign-in" ? (
                <Link
                  href={signInUrl(path)}
                  className="text-sm font-medium text-destructive underline underline-offset-4"
                >
                  Sign in
                </Link>
              ) : null}
              {problem.offer === "retry" ? (
                <Button variant="outline" size="sm" onClick={retry}>
                  Retry
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>

      <div className="border-t bg-background">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 py-4 sm:px-6">
          <ChatInput busy={busy} onSend={send} onStop={stop} />
        </div>
      </div>
    </div>
  );
}
