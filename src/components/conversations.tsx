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
  type Conversation,
  getConversations,
  getServerConversations,
  isBehind,
  lastSignOut,
  saveConversation,
  subscribe,
  upsertConversation,
  withUnsaved,
} from "@/lib/conversations";

type Props = {
  owner: string;
  /** What the assistant is called. */
  assistant: string;
};

/**
 * The chat with the person's saved conversations beside it: a sidebar on
 * wider screens, a select and a New chat button on a phone. The page opens on
 * a new, empty conversation, which is saved once its first reply ends. A
 * sign-out, in this tab or another, starts it afresh: a chat still in memory
 * would otherwise save again what the sign-out cleared.
 */
export function Conversations(props: Props) {
  const signOut = useSyncExternalStore(subscribe, lastSignOut, () => null);
  return <OpenConversations key={signOut} {...props} />;
}

function OpenConversations({ owner, assistant }: Props) {
  // Keep the new id out of the prerendered page: the build would otherwise
  // bake one id into the HTML that every visitor shares.
  use(io());
  const [activeId, setActiveId] = useState(() => crypto.randomUUID());
  const stored = useSyncExternalStore(
    subscribe,
    () => getConversations(owner),
    getServerConversations,
  );
  // Conversations the browser wouldn't store (storage blocked or full), kept
  // in the list for this visit so they can still be opened.
  const [unsaved, setUnsaved] = useState<readonly Conversation[]>([]);
  const conversations = withUnsaved(stored, unsaved);
  // Only the unsaved copies still in the list are pending: one that a later
  // save from another tab superseded no longer needs the notice.
  const pending = unsaved.some((conversation) =>
    conversations.includes(conversation),
  );
  const active = conversations.find(
    (conversation) => conversation.id === activeId,
  );
  // One chat for each conversation opened on this visit, kept after a switch
  // so a reply still streaming finishes and saves into its own conversation.
  const [chats] = useState(
    () => new Map<string, ReturnType<typeof createChat>>(),
  );
  // The chat kept for the open conversation may be behind the stored copy,
  // when another tab saved more of it. Drop it as `open` does, so the newer
  // messages show; the box keeps its text, since the same component shows
  // the new chat.
  if (isStale(chats.get(activeId), conversations, activeId))
    chats.delete(activeId);
  let chat = chats.get(activeId);
  if (!chat) {
    const id = activeId;
    chat = createChat({
      id,
      messages: active?.messages,
      onMessages: (messages) => {
        const saved = saveConversation(owner, id, messages);
        setUnsaved((list) =>
          saved
            ? list.filter((conversation) => conversation.id !== id)
            : upsertConversation(list, id, messages, Date.now()),
        );
      },
    });
    chats.set(id, chat);
  }

  function startNew() {
    setActiveId(crypto.randomUUID());
  }

  function open(id: string) {
    // A chat kept from earlier in this visit may be behind the stored copy,
    // when the conversation went on in another tab. Unless it's still
    // replying, drop it, so the stored messages show and a new question
    // doesn't save over them. A reply that couldn't be stored is the newest
    // copy, so its chat stays.
    if (isStale(chats.get(id), conversations, id)) chats.delete(id);
    setActiveId(id);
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
                onClick={() => open(conversation.id)}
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
        {pending && <UnsavedNotice />}
      </aside>

      {pending && (
        <div className="border-b px-4 py-2 md:hidden">
          <UnsavedNotice />
        </div>
      )}
      <div className="flex gap-2 border-b px-4 py-2 md:hidden">
        <Select
          value={active ? activeId : null}
          onValueChange={(id) => {
            if (typeof id === "string") open(id);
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

      <Chat key={activeId} chat={chat} assistant={assistant} />
    </div>
  );
}

function UnsavedNotice() {
  return (
    <p role="status" className="px-2.5 text-xs text-muted-foreground">
      History couldn&apos;t be saved in this browser.
    </p>
  );
}

/** Whether a kept chat is idle and behind its conversation's newest copy. */
function isStale(
  kept: ReturnType<typeof createChat> | undefined,
  conversations: readonly Conversation[],
  id: string,
): boolean {
  return (
    kept !== undefined &&
    kept.status !== "submitted" &&
    kept.status !== "streaming" &&
    isBehind(conversations, id, kept.messages)
  );
}
