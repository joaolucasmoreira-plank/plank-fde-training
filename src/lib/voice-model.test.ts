import { expect, it } from "vitest";

import { idle, next, type Voice, type VoiceEvent } from "./voice-model";

const run = (voice: Voice, ...events: VoiceEvent[]) =>
  events.reduce(next, voice);

it("runs a full turn, then stops and keeps the transcript", () => {
  const listening = next(idle, { type: "start" });
  expect(listening).toEqual({ state: "listening", turns: [], interim: "" });

  const hearing = next(listening, {
    type: "heard",
    text: "How many vacation",
    final: false,
  });
  expect(hearing).toEqual({ ...listening, interim: "How many vacation" });

  const thinking = next(hearing, {
    type: "heard",
    text: " How many vacation days do I get? ",
    final: true,
  });
  expect(thinking).toEqual({
    state: "thinking",
    turns: [{ speaker: "caller", text: "How many vacation days do I get?" }],
    interim: "",
  });

  const speaking = next(thinking, { type: "reply", text: "You get 25." });
  expect(speaking.state).toBe("speaking");
  expect(speaking.turns.at(-1)).toEqual({
    speaker: "workbot",
    text: "You get 25.",
  });

  const back = next(speaking, { type: "spoken" });
  expect(back).toEqual({ ...speaking, state: "listening" });

  const stopped = run(
    back,
    { type: "heard", text: "And sick", final: false },
    { type: "stop" },
  );
  expect(stopped).toEqual({
    state: "idle",
    turns: speaking.turns,
    interim: "",
  });
  for (const state of [thinking, speaking]) {
    expect(next(state, { type: "stop" })).toEqual({ ...state, state: "idle" });
  }
  expect(next(stopped, { type: "start" })).toEqual(listening);
});

it("goes back to listening when the caller talks over WorkBot", () => {
  const speaking = run(
    idle,
    { type: "start" },
    { type: "heard", text: "Hi", final: true },
    { type: "reply", text: "Hello! How can I help you today with" },
  );
  expect(speaking.state).toBe("speaking");

  const interrupted = next(speaking, {
    type: "heard",
    text: "Wait, one",
    final: false,
  });
  expect(interrupted).toEqual({
    state: "listening",
    turns: speaking.turns,
    interim: "Wait, one",
  });

  const stopped = next(speaking, { type: "heard", text: "Stop.", final: true });
  expect(stopped).toEqual({
    state: "thinking",
    turns: [...speaking.turns, { speaker: "caller", text: "Stop." }],
    interim: "",
  });
});

it("ignores events that don't fit the call's state", () => {
  const words: VoiceEvent = { type: "heard", text: "Hello", final: true };
  const listening = next(idle, { type: "start" });
  const thinking = next(listening, words);
  const speaking = next(thinking, { type: "reply", text: "Hi there." });

  const ignored: [Voice, VoiceEvent][] = [
    [idle, words],
    [thinking, words],
    [thinking, { type: "heard", text: "And also", final: false }],
    [listening, { type: "heard", text: "  ", final: true }],
    [speaking, { type: "heard", text: "", final: false }],
    [listening, { type: "reply", text: "Late." }],
    [idle, { type: "reply", text: "After hanging up." }],
    [listening, { type: "spoken" }],
    [thinking, { type: "spoken" }],
    [speaking, { type: "reply", text: "Twice." }],
    [speaking, { type: "start" }],
    [thinking, { type: "start" }],
    [idle, { type: "stop" }],
  ];
  for (const [voice, event] of ignored) {
    expect(next(voice, event)).toBe(voice);
  }
});
