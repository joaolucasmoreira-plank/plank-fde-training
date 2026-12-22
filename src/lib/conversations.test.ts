import type { UIMessage } from "ai";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  type Conversation,
  getConversations,
  getServerConversations,
  parseConversations,
  saveConversation,
  saveConversations,
  clearConversations,
  differs,
  isBehind,
  lastSignOut,
  storageKey,
  subscribe,
  titleFrom,
  upsertConversation,
  withUnsaved,
} from "./conversations";

/** A localStorage stand-in; `limit` makes setItem throw past that many characters. */
function fakeStorage(limit = Infinity) {
  const items = new Map<string, string>();
  return {
    items,
    getItem: (key: string) => items.get(key) ?? null,
    setItem: (key: string, value: string) => {
      if (value.length > limit) throw new Error("QuotaExceededError");
      items.set(key, value);
    },
    removeItem: (key: string) => void items.delete(key),
  };
}

function ask(id: string, text: string): UIMessage {
  return { id, role: "user", parts: [{ type: "text", text }] };
}

function answer(id: string, text: string): UIMessage {
  return { id, role: "assistant", parts: [{ type: "text", text }] };
}

function conversation(id: string, title: string, at = 1): Conversation {
  return { id, title, messages: [ask(`${id}-q`, title)], updatedAt: at };
}

let storage: ReturnType<typeof fakeStorage>;

beforeEach(() => {
  storage = fakeStorage();
  vi.stubGlobal("localStorage", storage);
  vi.stubGlobal("window", new EventTarget());
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("titleFrom", () => {
  it("takes the first question's text, on one line", () => {
    expect(
      titleFrom([
        ask("1", "  What is\n1234 * 5678?  "),
        answer("2", "7006652"),
        ask("3", "And again?"),
      ]),
    ).toBe("What is 1234 * 5678?");
  });

  it("cuts a long question to 60 characters with an ellipsis", () => {
    const title = titleFrom([ask("1", "word ".repeat(30))]);

    expect(title.length).toBeLessThanOrEqual(60);
    expect(title.endsWith("…")).toBe(true);
    expect(title).not.toMatch(/\s…$/);
  });

  it.each([
    ["an emoji", "😀"],
    ["a flag", "🇧🇷"],
    ["a family emoji", "👨‍👩‍👧"],
    ["an accented letter", "e\u0301"],
  ])("never cuts %s in half", (_, symbol) => {
    const title = titleFrom([
      ask("1", `${"a".repeat(58)}${symbol}${"b".repeat(10)}`),
    ]);

    expect(title).toBe(`${"a".repeat(58)}${symbol}…`);
  });

  it("counts an emoji as one character", () => {
    const question = "😀".repeat(60);

    expect(titleFrom([ask("1", question)])).toBe(question);
    expect(titleFrom([ask("1", `${question}😀`)])).toBe(`${"😀".repeat(59)}…`);
  });

  describe("in a browser without Intl.Segmenter", () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      vi.resetModules();
    });

    it("still cuts by character, keeping an emoji whole", async () => {
      vi.stubGlobal(
        "Intl",
        Object.assign(Object.create(Intl), { Segmenter: undefined }),
      );
      vi.resetModules();
      const fallback = await import("./conversations");

      expect(
        fallback.titleFrom([ask("1", `${"a".repeat(58)}😀${"b".repeat(10)}`)]),
      ).toBe(`${"a".repeat(58)}😀…`);
      expect(fallback.titleFrom([ask("1", "😀".repeat(60))])).toBe(
        "😀".repeat(60),
      );
    });
  });

  it("is empty without a question", () => {
    expect(titleFrom([])).toBe("");
    expect(titleFrom([answer("1", "Hello")])).toBe("");
  });
});

describe("upsertConversation", () => {
  it("puts a new conversation first, titled by its first question", () => {
    const list = [conversation("a", "Older")];

    const next = upsertConversation(list, "b", [ask("1", "Newer?")], 5);

    expect(next.map((c) => c.id)).toEqual(["b", "a"]);
    expect(next[0]).toMatchObject({ title: "Newer?", updatedAt: 5 });
  });

  it("moves an existing conversation to the front and keeps its title", () => {
    const list = [conversation("a", "First"), conversation("b", "Second")];
    const messages = [ask("1", "Changed?"), answer("2", "Yes")];

    const next = upsertConversation(list, "b", messages, 9);

    expect(next.map((c) => c.id)).toEqual(["b", "a"]);
    expect(next[0]).toMatchObject({ title: "Second", messages, updatedAt: 9 });
  });

  it("doesn't save a conversation with no question", () => {
    const list = [conversation("a", "First")];

    expect(upsertConversation(list, "b", [], 1)).toBe(list);
  });
});

describe("parseConversations", () => {
  it.each([
    ["nothing stored", null],
    ["text that isn't JSON", "{oops"],
    ["JSON that isn't a list", '{"id":"a"}'],
    [
      "a conversation without messages",
      '[{"id":"a","title":"A","updatedAt":1}]',
    ],
    [
      "a message without parts",
      '[{"id":"a","title":"A","updatedAt":1,"messages":[{"id":"m","role":"user"}]}]',
    ],
  ])("gives an empty list for %s", (_, raw) => {
    expect(parseConversations(raw)).toEqual([]);
  });

  it("reads a stored list", () => {
    const list = [conversation("a", "A")];

    expect(parseConversations(JSON.stringify(list))).toEqual(list);
  });
});

describe("the store", () => {
  it("keeps the same array while the stored text doesn't change", () => {
    saveConversations("ana@example.com", [conversation("a", "A")]);

    const first = getConversations("ana@example.com");
    expect(getConversations("ana@example.com")).toBe(first);

    saveConversations("ana@example.com", [conversation("b", "B")]);
    const second = getConversations("ana@example.com");
    expect(second).not.toBe(first);
    expect(second.map((c) => c.id)).toEqual(["b"]);
  });

  it("keeps a separate list for each person", () => {
    saveConversations("ana@example.com", [conversation("a", "Ana's")]);
    saveConversations("ben@example.com", [conversation("b", "Ben's")]);

    expect(getConversations("ana@example.com").map((c) => c.title)).toEqual([
      "Ana's",
    ]);
    expect(getConversations("ben@example.com").map((c) => c.title)).toEqual([
      "Ben's",
    ]);
  });

  it("gives an empty list when the stored data can't be read", () => {
    storage.items.set(storageKey("ana@example.com"), "not json");

    expect(getConversations("ana@example.com")).toEqual([]);
  });

  it("tells subscribers about a save in this tab and a change in another", () => {
    const listener = vi.fn();
    const stop = subscribe(listener);

    saveConversations("ana@example.com", [conversation("a", "A")]);
    expect(listener).toHaveBeenCalledTimes(1);

    const event = new Event("storage") as Event & { key: string };
    Object.defineProperty(event, "key", { value: storageKey("ana") });
    window.dispatchEvent(event);
    expect(listener).toHaveBeenCalledTimes(2);

    stop();
    saveConversations("ana@example.com", []);
    window.dispatchEvent(event);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("drops the oldest conversations when the storage is full", () => {
    const list = [
      conversation("new", "Newest"),
      conversation("mid", "Middle"),
      conversation("old", "Oldest"),
    ];
    storage = fakeStorage(JSON.stringify(list.slice(0, 2)).length);
    vi.stubGlobal("localStorage", storage);

    expect(saveConversations("ana@example.com", list)).toBe(true);
    expect(getConversations("ana@example.com").map((c) => c.id)).toEqual([
      "new",
      "mid",
    ]);
  });

  it("keeps what was stored when even one conversation doesn't fit", () => {
    saveConversations("ana@example.com", [conversation("a", "A")]);
    const before = storage.items.get(storageKey("ana@example.com"));
    storage.setItem = () => {
      throw new Error("QuotaExceededError");
    };

    expect(saveConversations("ana@example.com", [conversation("b", "B")])).toBe(
      false,
    );
    expect(storage.items.get(storageKey("ana@example.com"))).toBe(before);
  });

  it("saves a conversation into the newest stored list", () => {
    saveConversations("ana@example.com", [conversation("a", "A")]);

    saveConversation("ana@example.com", "b", [ask("1", "B?")], 7);
    saveConversation(
      "ana@example.com",
      "a",
      [ask("1", "A"), answer("2", "ok")],
      8,
    );

    expect(getConversations("ana@example.com").map((c) => c.id)).toEqual([
      "a",
      "b",
    ]);
  });

  it("serves the same empty list to the server render every time", () => {
    expect(getServerConversations()).toEqual([]);
    expect(getServerConversations()).toBe(getServerConversations());
  });
});

describe("withUnsaved", () => {
  it("keeps the stored list when every conversation was saved", () => {
    const stored = [conversation("a", "A", 2)];

    expect(withUnsaved(stored, [conversation("a", "A", 1)])).toBe(stored);
  });

  it("adds the ones that weren't saved, newest first", () => {
    const stored = [conversation("a", "A", 3), conversation("b", "B", 1)];

    const list = withUnsaved(stored, [conversation("c", "C", 2)]);

    expect(list.map((c) => c.id)).toEqual(["a", "c", "b"]);
  });

  it("lets a newer unsaved copy replace the stored one, in its place", () => {
    const stored = [conversation("a", "A", 3), conversation("b", "B", 1)];
    const newer = { ...conversation("b", "B", 4), messages: [ask("x", "B")] };

    const list = withUnsaved(stored, [newer]);

    expect(list.map((c) => c.id)).toEqual(["b", "a"]);
    expect(list[0]).toBe(newer);
  });
});

describe("isBehind", () => {
  const owner = "ana@example.com";
  const first = [ask("1", "Hi?"), answer("2", "Hello")];
  const more = [...first, ask("3", "More?"), answer("4", "Sure")];

  it("keeps a chat whose reply couldn't be stored", () => {
    saveConversation(owner, "a", first, 1);
    storage.setItem = () => {
      throw new Error("QuotaExceededError");
    };

    expect(saveConversation(owner, "a", more, 2)).toBe(false);
    const unsaved = upsertConversation([], "a", more, 2);
    const list = withUnsaved(getConversations(owner), unsaved);

    expect(list[0].messages).toBe(more);
    expect(isBehind(list, "a", more)).toBe(false);
  });

  it("drops a chat that another tab went on with and saved", () => {
    saveConversation(owner, "a", more, 3);
    const unsaved = upsertConversation([], "a", first, 2);
    const list = withUnsaved(getConversations(owner), unsaved);

    expect(isBehind(list, "a", first)).toBe(true);
  });

  it("keeps a chat that holds the stored messages and a question that failed", () => {
    saveConversation(owner, "a", first, 1);
    const list = getConversations(owner);

    expect(isBehind(list, "a", [...first, ask("3", "More?")])).toBe(false);
    expect(isBehind(list, "a", first.slice(0, 1))).toBe(true);
  });

  it("keeps a chat for a conversation not in the list", () => {
    expect(isBehind([], "a", first)).toBe(false);
  });
});

describe("differs", () => {
  it("tells whether a chat's messages match the stored ones", () => {
    const messages = [ask("1", "Hi?"), answer("2", "Hello")];

    expect(differs(messages, structuredClone(messages))).toBe(false);
    expect(differs([...messages, ask("3", "More?")], messages)).toBe(true);
  });
});

describe("saveConversation", () => {
  it("counts a conversation with no question as nothing to save", () => {
    expect(saveConversation("ana@example.com", "a", [])).toBe(true);
    expect(getConversations("ana@example.com")).toEqual([]);
  });

  it("says when the browser wouldn't store it", () => {
    storage.setItem = () => {
      throw new Error("QuotaExceededError");
    };

    expect(saveConversation("ana@example.com", "a", [ask("1", "A?")])).toBe(
      false,
    );
  });
});

describe("clearConversations", () => {
  it("removes one email's conversations and leaves another's", () => {
    saveConversations("ana@example.com", [conversation("a", "One")]);
    saveConversations("bo@example.com", [conversation("b", "Two")]);
    clearConversations("Ana@Example.com");
    expect(storage.items.has(storageKey("ana@example.com"))).toBe(false);
    expect(storage.items.has(storageKey("bo@example.com"))).toBe(true);
  });

  it("marks the sign-out even when storage is full until it has cleared it", () => {
    saveConversations("ana@example.com", [conversation("a", "One")]);
    const set = storage.setItem;
    storage.setItem = (key, value) => {
      if (storage.items.size > 0) throw new Error("QuotaExceededError");
      set(key, value);
    };
    const before = lastSignOut();
    clearConversations("ana@example.com");
    expect(lastSignOut()).not.toBe(before);
  });

  it("doesn't throw when the storage does", () => {
    storage.removeItem = () => {
      throw new Error("SecurityError");
    };
    expect(() => clearConversations("ana@example.com")).not.toThrow();
  });
});
