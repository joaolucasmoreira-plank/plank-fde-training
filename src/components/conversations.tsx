"use client";

import { cn } from "cn";
import { io } from "next/cache";
import { use, useState, useSyncExternalStore } from "react";

import { Chat, createChat } from "@/components/chat";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  getConversations,
  getServerConversations,
  saveConversation,
  subscribe,
} from "@/lib/conversations";

/**
 * The chat with the person's saved conversations beside it: a sidebar on
 * wider screens, a select and a New chat button on a phone. The page opens on
 * a new, empty conversation, which is saved once its first reply ends.
 */
export function Conversations({ owner }: { owner: string }) {
  // Keep the new id out of the prerendered page: the build would otherwise
  // bake one id into the HTML that every visitor shares.
  use(io());
  const [activeId, setActiveId] = useState(() => crypto.randomUUID());
  const conversations = useSyncExternalStore(
    subscribe,
    () => getConversations(owner),
    getServerConversations,
  );
  const active = conversations.find(
    (conversation) => conversation.id === activeId,
  );
  // One chat for each conversation opened on this visit, kept after a switch
  // so a reply still streaming finishes and saves into its own conversation.
  const [chats] = useState(
    () => new Map<string, ReturnType<typeof createChat>>(),
  );
  let chat = chats.get(activeId);
  if (!chat) {
    const id = activeId;
    chat = createChat({
      id,
      messages: active?.messages,
      onMessages: (messages) => saveConversation(owner, id, messages),
    });
    chats.set(id, chat);
  }

  function startNew() {
    setActiveId(crypto.randomUUID());
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col md:flex-row">
      <aside
        aria-label="Conversations"
        className="hidden w-48 shrink-0 flex-col gap-4 overflow-y-auto border-r p-2.5 md:flex"
      >
        <Button variant="outline" size="sm" className="mx-6" onClick={startNew}>
          New chat
        </Button>
        <ul className="flex flex-col gap-2">
          {conversations.map((conversation) => (
            <li key={conversation.id}>
              <button
                type="button"
                aria-current={conversation.id === activeId ? "true" : undefined}
                onClick={() => setActiveId(conversation.id)}
                title={conversation.title}
                className={cn(
                  "w-full truncate rounded-full px-2.5 text-left text-[0.8rem] leading-5 font-medium transition-colors outline-none hover:bg-muted focus-visible:ring-3 focus-visible:ring-ring/50",
                  conversation.id === activeId && "bg-muted",
                )}
              >
                {conversation.title}
              </button>
            </li>
          ))}
        </ul>
      </aside>

      <div className="flex gap-2 border-b px-4 py-2 md:hidden">
        <Select
          value={active ? activeId : null}
          onValueChange={(id) => {
            if (typeof id === "string") setActiveId(id);
          }}
          items={conversations.map((conversation) => ({
            value: conversation.id,
            label: conversation.title,
          }))}
        >
          <SelectTrigger
            aria-label="Saved conversations"
            className="min-w-0 flex-1"
            disabled={conversations.length === 0}
          >
            <SelectValue placeholder="New chat" className="truncate" />
          </SelectTrigger>
          <SelectContent>
            {conversations.map((conversation) => (
              <SelectItem
                key={conversation.id}
                value={conversation.id}
                label={conversation.title}
              >
                <span className="truncate">{conversation.title}</span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Button variant="outline" onClick={startNew}>
          New chat
        </Button>
      </div>

      <Chat key={activeId} chat={chat} />
    </div>
  );
}
