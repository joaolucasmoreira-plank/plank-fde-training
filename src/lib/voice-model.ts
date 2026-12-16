/**
 * The rules of a voice call, as a pure reducer: `next(voice, event)` returns
 * the call after the event. It holds no browser objects, so the call screen
 * is the only place that touches the microphone, the speech recognizer and
 * the speech synthesizer.
 */

export type VoiceState = "idle" | "listening" | "thinking" | "speaking";

export type Turn = { speaker: "caller" | "workbot"; text: string };

/** The longest turn, in characters, that `POST /api/voice` takes. */
export const maxTurnLength = 1000;

/** A call: its state, the turns spoken so far and the caller's words so far. */
export type Voice = {
  state: VoiceState;
  turns: readonly Turn[];
  interim: string;
};

export type VoiceEvent =
  | { type: "start" }
  | { type: "stop" }
  | { type: "heard"; text: string; final: boolean }
  | { type: "reply"; text: string }
  | { type: "spoken" };

export const idle: Voice = { state: "idle", turns: [], interim: "" };

/**
 * The call after `event`. An event that doesn't fit the call's state returns
 * `voice` itself, such as a reply that arrives after the caller hung up.
 */
export function next(voice: Voice, event: VoiceEvent): Voice {
  switch (event.type) {
    case "start":
      return voice.state === "idle" ? { ...idle, state: "listening" } : voice;
    case "stop":
      return voice.state === "idle"
        ? voice
        : { ...voice, state: "idle", interim: "" };
    case "heard":
      return heard(voice, event.text, event.final);
    case "reply":
      return voice.state === "thinking"
        ? {
            state: "speaking",
            turns: [...voice.turns, { speaker: "workbot", text: event.text }],
            interim: "",
          }
        : voice;
    case "spoken":
      return voice.state === "speaking"
        ? { ...voice, state: "listening" }
        : voice;
  }
}

function heard(voice: Voice, text: string, final: boolean): Voice {
  // Noise, such as a cough, gives no words: it neither cuts WorkBot off nor
  // adds an empty turn.
  if (text.trim() === "") return voice;
  switch (voice.state) {
    // While thinking, WorkBot is already answering what the caller said: a
    // final transcript now would start a second answer alongside it.
    case "idle":
    case "thinking":
      return voice;
    // The interruption: the caller talks over WorkBot, which stops to listen
    // and takes the words as it would while listening, so a final transcript
    // that arrives with no interim before it still gets an answer.
    case "speaking":
      return heard({ ...voice, state: "listening" }, text, final);
    case "listening":
      return final
        ? {
            state: "thinking",
            turns: [...voice.turns, { speaker: "caller", text: text.trim() }],
            interim: "",
          }
        : { ...voice, interim: text };
  }
}
