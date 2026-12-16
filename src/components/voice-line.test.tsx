// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sorry, VoiceLine } from "@/components/voice-line";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const request = {
  id: "7d0c1c55-0a3f-4b5e-9b67-2f1d0f2d1a10",
  title: "Restock labels for the reception badge printer",
  details: "The badge printer at reception is out of labels.",
  team: "operations",
  priority: "high",
  status: "open",
  createdAt: "2026-12-16T10:00:00.000Z",
};
const question = "Are visitors waiting for badges right now?";
const filing = `Thanks. It's with the operations team as "${request.title}".`;

const fetch = vi.fn<typeof globalThis.fetch>();
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  vi.stubGlobal("fetch", fetch);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<VoiceLine />));
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  fetch.mockReset();
  vi.unstubAllGlobals();
});

/** Lets pending fetches and promises settle, as React sees them. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
}

function button(name: string) {
  const found = [...host.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name,
  );
  if (!found) throw new Error(`No button "${name}"`);
  return found;
}

function status() {
  return host.querySelector("[aria-live]")!.textContent;
}

function transcript() {
  return [...host.querySelectorAll('[aria-label="Transcript"] li')].map(
    (li) => li.textContent,
  );
}

/** Types into the field and sends it, the way a person does. */
function fill(text: string) {
  const field = host.querySelector("input")!;
  act(() => {
    Object.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value",
    )!.set!.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  return field;
}

async function say(text: string) {
  fill(text);
  await act(async () => button("Send").click());
}

/** The turns the page's last request to /api/voice sent. */
function sent() {
  const [url, init] = fetch.mock.lastCall!;
  expect(url).toBe("/api/voice");
  return JSON.parse(String(init?.body)).turns;
}

function reply(status: number, body: unknown) {
  fetch.mockResolvedValueOnce(Response.json(body, { status }));
}

describe("VoiceLine, typed", () => {
  it("asks a question, then files the request, shows its card and ends the call", async () => {
    expect(status()).toBe("Not in a call");

    reply(200, { say: question, request: null });
    await say("The badge printer at reception is out of labels.");
    await settle();

    expect(sent()).toEqual([
      {
        speaker: "caller",
        text: "The badge printer at reception is out of labels.",
      },
    ]);
    // No speech here: the line counts as said at once.
    expect(status()).toBe("Listening");
    expect(transcript()).toEqual([
      "The badge printer at reception is out of labels.",
      question,
    ]);
    expect(host.textContent).not.toContain("Filed with");

    reply(201, { say: filing, request });
    await say("Yes, there's a queue.");
    await settle();

    expect(sent()).toHaveLength(3);
    expect(transcript().at(-1)).toBe(filing);
    expect(host.textContent).toContain(
      `Filed with the operations team as ${request.title}`,
    );
    const link = [...host.querySelectorAll("a")].find(
      (a) => a.textContent === "Open the request",
    );
    expect(link?.getAttribute("href")).toBe(`/requests/${request.id}`);
    expect(status()).toBe("Not in a call");
    expect(button("Start the call")).toBeTruthy();
  });

  it("says sorry and ends the call when the turn fails, with no card", async () => {
    reply(503, { error: "The model didn't answer" });
    await say("The badge printer is out of labels.");
    await settle();

    expect(transcript().at(-1)).toBe(sorry);
    expect(host.textContent).not.toContain("Filed with");
    expect(status()).toBe("Not in a call");
  });

  it("says sorry when the network fails", async () => {
    fetch.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    await say("The badge printer is out of labels.");
    await settle();

    expect(transcript().at(-1)).toBe(sorry);
    expect(status()).toBe("Not in a call");
  });

  it("can't send while WorkBot thinks", async () => {
    fetch.mockReturnValueOnce(new Promise(() => {}));
    await say("The badge printer is out of labels.");

    expect(status()).toBe("Thinking");
    expect(button("Send").disabled).toBe(true);

    // Enter still submits the form: the words stay in the field.
    const field = fill("And the ink");
    await act(async () => host.querySelector("form")!.requestSubmit());
    expect(field.value).toBe("And the ink");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("says the browser can't listen when it has no speech recognizer", async () => {
    await act(async () => button("Start the call").click());

    expect(status()).toBe("Listening");
    expect(host.textContent).toContain("type what happened instead");
  });
});

/** A stand-in for the browser's recognizer; the test says what it hears. */
class FakeRecognition {
  static last: FakeRecognition;
  continuous = false;
  interimResults = false;
  onresult:
    ((event: { resultIndex: number; results: unknown }) => void) | null = null;
  onerror: ((event: { error: string }) => void) | null = null;
  onend: (() => void) | null = null;
  start = vi.fn();
  abort = vi.fn();
  constructor() {
    FakeRecognition.last = this;
  }
  hear(transcript: string, isFinal: boolean) {
    this.hearAll([[transcript, isFinal]]);
  }
  /** One event with several results, as when a sentence ends and the next starts. */
  hearAll(changed: [string, boolean][]) {
    const results = changed.map(([transcript, isFinal]) =>
      Object.assign([{ transcript }], { isFinal }),
    );
    act(() => this.onresult?.({ resultIndex: 0, results }));
  }
}

describe("VoiceLine, spoken", () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  let utterance: { onend?: () => void; onerror?: () => void };

  beforeEach(() => {
    vi.stubGlobal("SpeechRecognition", FakeRecognition);
    vi.stubGlobal("speechSynthesis", { speak, cancel });
    vi.stubGlobal(
      "SpeechSynthesisUtterance",
      class {
        onend?: () => void;
        onerror?: () => void;
        constructor(public text: string) {
          // eslint-disable-next-line @typescript-eslint/no-this-alias
          utterance = this;
        }
      },
    );
    speak.mockReset();
    cancel.mockReset();
  });

  it("listens with a moving waveform, speaks WorkBot's line, and stops when cut off", async () => {
    await act(async () => button("Start the call").click());

    const recognition = FakeRecognition.last;
    expect(recognition.start).toHaveBeenCalled();
    expect(recognition.continuous).toBe(true);
    expect(recognition.interimResults).toBe(true);
    expect(status()).toBe("Listening");
    expect(host.querySelector('[data-moving="true"]')).not.toBeNull();

    recognition.hear("The badge printer", false);
    expect(transcript()).toEqual(["The badge printer"]);

    reply(200, { say: question, request: null });
    recognition.hear("The badge printer is out of labels.", true);
    await settle();

    expect(status()).toBe("Speaking");
    expect(speak).toHaveBeenCalledWith(
      expect.objectContaining({ text: question }),
    );
    expect(host.querySelector('[data-moving="true"]')).toBeNull();

    // The caller cuts in: the line is cancelled, and cancelling fires `error`,
    // which mustn't move the call on a second time.
    recognition.hear("Yes", false);
    expect(cancel).toHaveBeenCalled();
    expect(status()).toBe("Listening");
    await act(async () => utterance.onerror?.());
    expect(status()).toBe("Listening");
    expect(transcript().at(-1)).toBe("Yes");
  });

  it("listens again when the recognizer stops after a pause, until the call ends", async () => {
    await act(async () => button("Start the call").click());
    const recognition = FakeRecognition.last;

    act(() => recognition.onend?.());
    expect(recognition.start).toHaveBeenCalledTimes(2);

    await act(async () => button("Hang up").click());
    expect(recognition.abort).toHaveBeenCalled();
    act(() => recognition.onend?.());
    expect(recognition.start).toHaveBeenCalledTimes(2);
    expect(status()).toBe("Not in a call");
  });

  it("moves on when the line ends", async () => {
    await act(async () => button("Start the call").click());
    reply(200, { say: question, request: null });
    FakeRecognition.last.hear("The badge printer is out of labels.", true);
    await settle();

    await act(async () => utterance.onend?.());

    expect(status()).toBe("Listening");
  });

  it("stops listening on an error a restart can't fix, but not on a pause", async () => {
    await act(async () => button("Start the call").click());
    const recognition = FakeRecognition.last;

    act(() => recognition.onerror?.({ error: "no-speech" }));
    act(() => recognition.onend?.());
    expect(recognition.start).toHaveBeenCalledTimes(2);
    expect(host.textContent).not.toContain("type what happened instead");

    act(() => recognition.onerror?.({ error: "audio-capture" }));
    act(() => recognition.onend?.());
    expect(recognition.start).toHaveBeenCalledTimes(2);
    expect(host.textContent).toContain("type what happened instead");
    expect(host.querySelector('[data-moving="true"]')).toBeNull();
  });

  it("ends the call, sending nothing, when the caller talks over the filing line", async () => {
    await act(async () => button("Start the call").click());
    reply(201, { say: filing, request });
    FakeRecognition.last.hear("The badge printer is out of labels.", true);
    await settle();
    expect(status()).toBe("Speaking");

    FakeRecognition.last.hear("Thanks, bye.", true);
    await settle();

    expect(fetch).toHaveBeenCalledOnce();
    expect(cancel).toHaveBeenCalled();
    expect(status()).toBe("Not in a call");
    expect(host.textContent).toContain("Filed with the operations team");
  });

  it("keeps a finished sentence when the next one starts in the same event", async () => {
    await act(async () => button("Start the call").click());
    fetch.mockReturnValueOnce(new Promise(() => {}));

    FakeRecognition.last.hearAll([
      ["The badge printer is out of labels.", true],
      ["And", false],
    ]);

    expect(sent()).toEqual([
      { speaker: "caller", text: "The badge printer is out of labels." },
    ]);
  });

  it("keeps typed words in the field while WorkBot says its last line", async () => {
    await act(async () => button("Start the call").click());
    reply(201, { say: filing, request });
    FakeRecognition.last.hear("The badge printer is out of labels.", true);
    await settle();
    expect(status()).toBe("Speaking");

    const field = fill("And the ink");
    await act(async () => button("Send").click());

    expect(field.value).toBe("And the ink");
    expect(status()).toBe("Speaking");
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("sends at most 1,000 characters of what it hears", async () => {
    await act(async () => button("Start the call").click());
    fetch.mockReturnValueOnce(new Promise(() => {}));

    FakeRecognition.last.hear("a".repeat(1200), true);

    expect(sent()[0].text).toHaveLength(1000);
  });

  it("says the microphone is off when the browser refuses it, and still takes typing", async () => {
    await act(async () => button("Start the call").click());

    act(() => FakeRecognition.last.onerror?.({ error: "not-allowed" }));

    expect(host.textContent).toContain("type what happened instead");
    reply(200, { say: question, request: null });
    await say("The badge printer is out of labels.");
    await settle();
    expect(transcript().at(-1)).toBe(question);
  });
});
