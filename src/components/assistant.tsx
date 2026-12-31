"use client";

import { io } from "next/cache";
import { use, useState } from "react";

import { Chat, createChat } from "@/components/chat";

/**
 * The console's assistant: one conversation for this visit, kept apart from
 * the saved ones on /chat. Nothing is stored, so a reload starts afresh.
 */
export function Assistant({ assistant }: { assistant: string }) {
  // Keep the new id out of the prerendered page: the build would otherwise
  // bake one id into the HTML that every visitor shares.
  use(io());
  const [chat] = useState(() =>
    createChat({ id: crypto.randomUUID(), onMessages: () => {}, drafts: true }),
  );

  return <Chat chat={chat} assistant={assistant} path="/admin/assistant" />;
}
