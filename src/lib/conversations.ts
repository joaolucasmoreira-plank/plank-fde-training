import type { UIMessage } from "ai";

/**
 * Conversations with WorkBot, kept in this browser's localStorage, one list
 * per signed-in person. Nothing here reaches the server.
 */
export type Conversation = {
  id: string;
  /** The first question, cut to TITLE_LENGTH characters. */
  title: string;
  messages: UIMessage[];
  /** When the conversation last got a reply, in milliseconds. */
  updatedAt: number;
};

export const TITLE_LENGTH = 60;

const empty: readonly Conversation[] = Object.freeze([]);

/** The storage key of one person's list. */
export function storageKey(owner: string): string {
  return `workbot:conversations:${owner.toLowerCase()}`;
}

const signOutKey = "workbot:signed-out";

/**
 * Marks the latest sign-out in this browser, in any tab. A reply asked for
 * before it changed must not be saved: the conversations were cleared since.
 */
export function lastSignOut(): string | null {
  try {
    return localStorage.getItem(signOutKey);
  } catch {
    return null;
  }
}

/** Removes one person's conversations from this browser. Never throws. */
export function clearConversations(owner: string): void {
  const marked = markSignOut();
  try {
    localStorage.removeItem(storageKey(owner));
  } catch {
    // Storage is blocked: there is nothing to clear, and signing out goes on.
  }
  // Full storage has room for the mark once the conversations are gone.
  if (!marked) markSignOut();
  for (const listener of listeners) listener();
}

function markSignOut(): boolean {
  try {
    localStorage.setItem(signOutKey, crypto.randomUUID());
    return true;
  } catch {
    return false;
  }
}

/**
 * The title for a conversation: its first question's text, on one line, cut
 * to TITLE_LENGTH characters with "…". Empty when there's no question yet.
 */
export function titleFrom(messages: readonly UIMessage[]): string {
  const first = messages.find((message) => message.role === "user");
  if (!first) return "";
  const text = first.parts
    .map((part) => (part.type === "text" ? part.text : ""))
    .join(" ")
    .replace(/\s+/g, " ")
    .trim();
  // Counted in characters as a reader sees them (graphemes), not UTF-16 units,
  // so the cut never splits an emoji, a flag or an accented letter. Only the
  // first TITLE_LENGTH + 1 are read, however long the question is.
  const characters: string[] = [];
  for (const segment of charactersOf(text)) {
    if (characters.push(segment) > TITLE_LENGTH) break;
  }
  return characters.length > TITLE_LENGTH
    ? `${characters
        .slice(0, TITLE_LENGTH - 1)
        .join("")
        .trimEnd()}…`
    : text;
}

// Intl.Segmenter arrived in Firefox 125, and Next.js supports Firefox 111+.
// Without it, the cut falls back to code points, which keep a single emoji
// whole but can still split a flag or a joined emoji.
const graphemes =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : undefined;

function* charactersOf(text: string): Generator<string> {
  if (!graphemes) {
    yield* text;
    return;
  }
  for (const { segment } of graphemes.segment(text)) yield segment;
}

/**
 * The list with this conversation saved at the front: an existing one keeps
 * its title and takes the new messages; a new one takes its title from its
 * first question. A conversation with no question isn't saved.
 */
export function upsertConversation(
  list: readonly Conversation[],
  id: string,
  messages: UIMessage[],
  now: number,
): readonly Conversation[] {
  const existing = list.find((conversation) => conversation.id === id);
  const title = existing?.title || titleFrom(messages);
  if (!title) return list;
  return [
    { id, title, messages, updatedAt: now },
    ...list.filter((conversation) => conversation.id !== id),
  ];
}

function isMessage(value: unknown): value is UIMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Record<string, unknown>;
  return (
    typeof message.id === "string" &&
    (message.role === "user" ||
      message.role === "assistant" ||
      message.role === "system") &&
    Array.isArray(message.parts) &&
    message.parts.every(
      (part) =>
        typeof part === "object" &&
        part !== null &&
        typeof (part as Record<string, unknown>).type === "string",
    )
  );
}

function isConversation(value: unknown): value is Conversation {
  if (typeof value !== "object" || value === null) return false;
  const conversation = value as Record<string, unknown>;
  return (
    typeof conversation.id === "string" &&
    typeof conversation.title === "string" &&
    typeof conversation.updatedAt === "number" &&
    Array.isArray(conversation.messages) &&
    conversation.messages.every(isMessage)
  );
}

/** The stored text as a list; anything it can't read gives an empty one. */
export function parseConversations(
  raw: string | null,
): readonly Conversation[] {
  if (!raw) return empty;
  try {
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) && value.every(isConversation) ? value : empty;
  } catch {
    return empty;
  }
}

function storage(): Storage | undefined {
  try {
    return typeof localStorage === "undefined" ? undefined : localStorage;
  } catch {
    // Reading localStorage throws when the browser blocks storage.
    return undefined;
  }
}

function read(owner: string): string | null {
  try {
    return storage()?.getItem(storageKey(owner)) ?? null;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

/**
 * Calls `listener` when a list changes or someone signs out, in this tab or
 * another one. Returns the function that stops it, as useSyncExternalStore
 * expects.
 */
export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  const fromOtherTab = (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === signOutKey ||
      event.key.startsWith("workbot:conversations:")
    )
      listener();
  };
  if (typeof window !== "undefined")
    window.addEventListener("storage", fromOtherTab);
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined")
      window.removeEventListener("storage", fromOtherTab);
  };
}

// The last list parsed for each person, by its stored text: unchanged text
// gives the same array, so useSyncExternalStore doesn't render again.
const cache = new Map<
  string,
  { raw: string | null; list: readonly Conversation[] }
>();

/** One person's conversations, newest first. */
export function getConversations(owner: string): readonly Conversation[] {
  const raw = read(owner);
  const cached = cache.get(owner);
  if (cached && cached.raw === raw) return cached.list;
  const list = parseConversations(raw);
  cache.set(owner, { raw, list });
  return list;
}

/**
 * The list the server renders, and the browser's first render with it: always
 * the same empty one, so they agree. The stored list arrives after hydration.
 */
export function getServerConversations(): readonly Conversation[] {
  return empty;
}

/**
 * Stores one person's list. When the browser's storage is full, drops the
 * oldest conversations until it fits; when it still doesn't, keeps what was
 * stored before. Returns whether anything was stored.
 */
export function saveConversations(
  owner: string,
  list: readonly Conversation[],
): boolean {
  const store = storage();
  if (!store) return false;
  for (let kept = list.length; kept > 0; kept--) {
    try {
      store.setItem(storageKey(owner), JSON.stringify(list.slice(0, kept)));
      for (const listener of listeners) listener();
      return true;
    } catch {
      // Full, or storage is blocked: try again with one conversation fewer.
    }
  }
  return false;
}

/**
 * Saves a conversation's messages into the newest stored list, so a reply that
 * finishes after a switch doesn't undo a save made meanwhile. Returns false
 * only when the browser wouldn't store it; a conversation with no question has
 * nothing to save, which counts as done.
 */
export function saveConversation(
  owner: string,
  id: string,
  messages: UIMessage[],
  now = Date.now(),
): boolean {
  const list = getConversations(owner);
  const next = upsertConversation(list, id, messages, now);
  return next === list ? true : saveConversations(owner, next);
}

/**
 * The stored list plus the conversations this visit couldn't store, newest
 * first. Of two copies of one conversation, the newer wins: an unsaved reply
 * beats the older stored copy, and a later save from another tab beats the
 * unsaved one.
 */
export function withUnsaved(
  stored: readonly Conversation[],
  unsaved: readonly Conversation[],
): readonly Conversation[] {
  const newer = unsaved.filter((conversation) => {
    const saved = stored.find((copy) => copy.id === conversation.id);
    return !saved || conversation.updatedAt > saved.updatedAt;
  });
  if (newer.length === 0) return stored;
  return [
    ...stored.filter(
      (saved) => !newer.some((conversation) => conversation.id === saved.id),
    ),
    ...newer,
  ].sort((a, b) => b.updatedAt - a.updatedAt);
}

/**
 * Whether a chat kept from earlier in this visit is behind the newest copy of
 * its conversation in the list, as when another tab went on with it. A chat
 * whose reply couldn't be stored isn't: the list holds that reply too. Nor is
 * one that holds all of the copy and more, such as a question that failed.
 */
export function isBehind(
  list: readonly Conversation[],
  id: string,
  held: readonly UIMessage[],
): boolean {
  const newest = list.find((conversation) => conversation.id === id);
  return (
    newest !== undefined &&
    differs(newest.messages, held.slice(0, newest.messages.length))
  );
}

/**
 * Whether the stored messages differ from the ones a chat holds, as when the
 * conversation went on in another tab.
 */
export function differs(
  stored: readonly UIMessage[],
  held: readonly UIMessage[],
): boolean {
  return JSON.stringify(stored) !== JSON.stringify(held);
}
