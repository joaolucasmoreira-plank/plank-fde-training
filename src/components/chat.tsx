"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport } from "ai";
import Link from "next/link";
import { useEffect, useRef } from "react";

import { ChatInput } from "@/components/chat-input";
import { Message } from "@/components/message";
import { chatErrorMessage, isNearBottom } from "@/lib/chat-view";
import { signInUrl } from "@/lib/auth-paths";

const transport = new DefaultChatTransport({ api: "/api/chat" });

/**
 * A conversation with WorkBot through /api/chat. Nothing is saved: reloading
 * the page starts a new one.
 */
export function Chat() {
  const { messages, sendMessage, status, stop, error, clearError } = useChat({
    transport,
    // At most about 20 renders a second while a reply streams, so a long
    // reply isn't re-parsed as Markdown on every chunk.
    throttle: 50,
  });
  const list = useRef<HTMLDivElement>(null);
  // Whether the reader is at the end of the list, so new text keeps them
  // there. Scrolling up turns it off; scrolling back down turns it on.
  const following = useRef(true);

  useEffect(() => {
    const el = list.current;
    if (el && following.current) el.scrollTop = el.scrollHeight;
  }, [messages, status, error]);

  const busy = status === "submitted" || status === "streaming";
  const problem = error ? chatErrorMessage(error) : null;

  function send(text: string) {
    if (error) clearError();
    following.current = true;
    void sendMessage({ text });
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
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
              Ask WorkBot anything about your requests and policies.
            </p>
          ) : null}
          {messages.map((message, index) => (
            <Message
              key={message.id}
              message={message}
              live={busy && index === messages.length - 1}
            />
          ))}
          {status === "submitted" ? (
            <span
              role="status"
              aria-label="WorkBot is thinking"
              className="size-2.5 animate-pulse rounded-full bg-foreground/60"
            />
          ) : null}
        </div>
      </div>

      <div className="border-t bg-background">
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-2 px-4 py-4 sm:px-6">
          {problem ? (
            <p role="alert" className="text-sm text-destructive">
              {problem.text}{" "}
              {problem.signIn ? (
                <Link
                  href={signInUrl("/chat")}
                  className="font-medium underline underline-offset-4"
                >
                  Sign in
                </Link>
              ) : null}
            </p>
          ) : null}
          <ChatInput busy={busy} onSend={send} onStop={stop} />
        </div>
      </div>
    </div>
  );
}
