// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { sorry, VoiceLine } from "@/components/voice-line";
import type { Listener } from "@/lib/recorder";

// The microphone is a fake each test drives; src/lib/recorder.test.ts tests
// when an utterance ends.
const microphone = vi.hoisted(() => vi.fn());
vi.mock("@/lib/recorder", () => ({ microphone }));

/** A stand-in for the browser's microphone; the test says what it records. */
function fakeMicrophone() {
  let onClip: (audio: Blob) => void = () => {};
  let onBlocked = () => {};
  return {
    start: vi.fn<Listener["start"]>((clip, blocked) => {
      onClip = clip;
      onBlocked = blocked;
    }),
    listen: vi.fn(),
    pause: vi.fn(),
    stop: vi.fn(),
    /** One utterance ends, recorded as `audio`. */
    clip(audio = new Blob(["sound"], { type: "audio/webm" })) {
      act(() => onClip(audio));
    },
    block() {
      act(() => onBlocked());
    },
  };
}
let ears: ReturnType<typeof fakeMicrophone>;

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
  ears = fakeMicrophone();
  microphone.mockReset();
  microphone.mockReturnValue(ears);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<VoiceLine canHear />));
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

  it("says the browser can't listen when it has no microphone", async () => {
    microphone.mockReturnValue(null);
    await act(async () => button("Start the call").click());

    expect(status()).toBe("Listening");
    expect(host.textContent).toContain("type what happened instead");
  });

  it("doesn't open the microphone when there's no transcriber", async () => {
    act(() => root.render(<VoiceLine canHear={false} />));
    await act(async () => button("Start the call").click());

    expect(microphone).not.toHaveBeenCalled();
    expect(host.textContent).toContain("type what happened instead");
    reply(200, { say: question, request: null });
    await say("The badge printer is out of labels.");
    await settle();
    expect(transcript().at(-1)).toBe(question);
  });
});

/** A reply to /api/transcribe the test resolves itself. */
function heldTranscript() {
  let resolve!: (response: Response) => void;
  fetch.mockReturnValueOnce(new Promise((done) => (resolve = done)));
  return (text: string) => act(async () => resolve(Response.json({ text })));
}

describe("VoiceLine, spoken", () => {
  const speak = vi.fn();
  const cancel = vi.fn();
  let utterance: { onend?: () => void; onerror?: () => void };

  beforeEach(() => {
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

  /** Starts the call and says `text`, transcribed as it was said; `then` is WorkBot's answer. */
  async function speakUp(text: string, then?: [number, unknown]) {
    await act(async () => button("Start the call").click());
    reply(200, { text });
    if (then) reply(...then);
    ears.clip();
    await settle();
  }

  it("records while listening, shows it's transcribing, then takes the transcript as a turn", async () => {
    await act(async () => button("Start the call").click());

    expect(ears.start).toHaveBeenCalledOnce();
    expect(ears.listen).toHaveBeenCalled();
    expect(status()).toBe("Listening");
    expect(host.querySelector('[data-moving="true"]')).not.toBeNull();

    const transcribed = heldTranscript();
    const audio = new Blob(["sound"], { type: "audio/webm" });
    ears.clip(audio);

    const [url, init] = fetch.mock.lastCall!;
    expect(url).toBe("/api/transcribe");
    expect(init?.method).toBe("POST");
    expect((init?.body as FormData).get("audio")).toBeInstanceOf(Blob);
    expect(transcript()).toEqual(["Transcribing…"]);
    expect(ears.pause).toHaveBeenCalled();
    expect(host.querySelector('[data-moving="true"]')).toBeNull();

    reply(200, { say: question, request: null });
    await transcribed("The badge printer is out of labels.");
    await settle();

    expect(sent()).toEqual([
      { speaker: "caller", text: "The badge printer is out of labels." },
    ]);
    expect(status()).toBe("Speaking");
    expect(speak).toHaveBeenCalledWith(
      expect.objectContaining({ text: question }),
    );
    expect(transcript()).toEqual([
      "The badge printer is out of labels.",
      question,
    ]);
  });

  it("doesn't record while WorkBot thinks or speaks, and records again when its line ends", async () => {
    await act(async () => button("Start the call").click());
    reply(200, { text: "The badge printer is out of labels." });
    reply(200, { say: question, request: null });
    ears.listen.mockClear();
    ears.clip();
    await settle();

    expect(status()).toBe("Speaking");
    expect(ears.listen).not.toHaveBeenCalled();
    expect(ears.pause).toHaveBeenCalled();

    await act(async () => utterance.onend?.());

    expect(status()).toBe("Listening");
    expect(ears.listen).toHaveBeenCalledOnce();
  });

  it("listens again, adding no turn, when nothing was made out", async () => {
    await speakUp("");

    expect(transcript()).toEqual([]);
    expect(status()).toBe("Listening");
    expect(ears.listen).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledOnce();
  });

  it("says it couldn't make it out when transcription fails, and listens again", async () => {
    await act(async () => button("Start the call").click());
    reply(503, { error: "The transcriber didn't answer" });
    ears.clip();
    await settle();

    expect(host.textContent).toContain("Couldn't make that out");
    expect(transcript()).toEqual([]);
    expect(status()).toBe("Listening");
    expect(ears.listen).toHaveBeenCalledTimes(2);

    reply(200, { text: "The badge printer is out of labels." });
    fetch.mockReturnValueOnce(new Promise(() => {}));
    ears.clip();
    await settle();
    expect(host.textContent).not.toContain("Couldn't make that out");
  });

  it("stops WorkBot's line and listens again when the caller presses Interrupt", async () => {
    await speakUp("The badge printer is out of labels.", [
      200,
      { say: question, request: null },
    ]);
    expect(status()).toBe("Speaking");
    ears.listen.mockClear();

    await act(async () => button("Interrupt").click());

    expect(cancel).toHaveBeenCalled();
    expect(status()).toBe("Listening");
    expect(ears.listen).toHaveBeenCalledOnce();
    // Cancelling fires `error`, which mustn't move the call on a second time.
    await act(async () => utterance.onerror?.());
    expect(status()).toBe("Listening");
    expect(() => button("Interrupt")).toThrow();
  });

  it("ends the call when the caller interrupts the filing line", async () => {
    await speakUp("The badge printer is out of labels.", [
      201,
      { say: filing, request },
    ]);
    expect(status()).toBe("Speaking");

    await act(async () => button("Interrupt").click());

    expect(cancel).toHaveBeenCalled();
    expect(ears.stop).toHaveBeenCalled();
    expect(status()).toBe("Not in a call");
    expect(host.textContent).toContain("Filed with the operations team");
  });

  it("closes the microphone and drops the transcription on hang-up", async () => {
    await act(async () => button("Start the call").click());
    const transcribed = heldTranscript();
    ears.clip();
    const signal = fetch.mock.lastCall![1]!.signal!;

    await act(async () => button("Hang up").click());

    expect(ears.stop).toHaveBeenCalled();
    expect(signal.aborted).toBe(true);
    expect(transcript()).toEqual([]);
    await transcribed("The badge printer is out of labels.");
    await settle();
    expect(transcript()).toEqual([]);
    expect(status()).toBe("Not in a call");
  });

  it("drops the clip being transcribed when the caller types instead", async () => {
    await act(async () => button("Start the call").click());
    const transcribed = heldTranscript();
    ears.clip();
    const signal = fetch.mock.lastCall![1]!.signal!;

    reply(200, { say: question, request: null });
    await say("The badge printer is out of labels.");
    await settle();
    await transcribed("Something else entirely.");
    await settle();

    expect(signal.aborted).toBe(true);
    expect(sent()).toEqual([
      { speaker: "caller", text: "The badge printer is out of labels." },
    ]);
    expect(transcript()).not.toContain("Something else entirely.");
    expect(transcript()).not.toContain("Transcribing…");
  });

  it("keeps typed words in the field while WorkBot says its last line", async () => {
    await speakUp("The badge printer is out of labels.", [
      201,
      { say: filing, request },
    ]);
    expect(status()).toBe("Speaking");

    const field = fill("And the ink");
    await act(async () => button("Send").click());

    expect(field.value).toBe("And the ink");
    expect(status()).toBe("Speaking");
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it("sends at most 1,000 characters of what it hears", async () => {
    fetch.mockReturnValueOnce(
      Promise.resolve(Response.json({ text: "a".repeat(1200) })),
    );
    fetch.mockReturnValueOnce(new Promise(() => {}));
    await act(async () => button("Start the call").click());
    ears.clip();
    await settle();

    expect(sent()[0].text).toHaveLength(1000);
  });

  it("says the microphone is off when the browser refuses it, and still takes typing", async () => {
    await act(async () => button("Start the call").click());

    ears.block();

    expect(host.textContent).toContain("type what happened instead");
    expect(host.querySelector('[data-moving="true"]')).toBeNull();
    reply(200, { say: question, request: null });
    await say("The badge printer is out of labels.");
    await settle();
    expect(transcript().at(-1)).toBe(question);
  });
});
