"use client";

import { cn } from "cn";
import Link from "next/link";
import {
  useEffect,
  useEffectEvent,
  useReducer,
  useRef,
  useState,
  type FormEvent,
} from "react";

import type { PostTranscribeResponse } from "@/app/api/transcribe/types";
import type { PostVoiceResponse } from "@/app/api/voice/types";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { microphone, type Listener } from "@/lib/recorder";
import {
  idle,
  maxTurnLength,
  next,
  type Turn,
  type VoiceState,
} from "@/lib/voice-model";

/** Says WorkBot's lines: `speak` resolves when the line ends or is cut off. */
export type Speaker = { speak(text: string): Promise<void>; stop(): void };

/** The browser's speech synthesizer as a Speaker, or null without one. */
export function webSpeechSpeaker(): Speaker | null {
  if (!("speechSynthesis" in window)) return null;
  return {
    speak(text) {
      return new Promise((resolve) => {
        const utterance = new SpeechSynthesisUtterance(text);
        // Chrome sometimes never fires `end`: give up after about as long as
        // the line takes to say.
        const timer = setTimeout(done, 2000 + text.length * 80);
        function done() {
          clearTimeout(timer);
          resolve();
        }
        // Cancelling fires `error`, so a cut-off line resolves too.
        utterance.onend = done;
        utterance.onerror = done;
        speechSynthesis.cancel();
        speechSynthesis.speak(utterance);
      });
    },
    stop() {
      speechSynthesis.cancel();
    },
  };
}

/** What WorkBot says when its turn fails: the call ends after it. */
export const sorry =
  "Sorry, I couldn't file that just now. Please try again in a few minutes.";

/** What the caller said in `audio`, from `POST /api/transcribe`, or null when it failed. */
async function transcribe(
  audio: Blob,
  signal: AbortSignal,
): Promise<string | null> {
  const form = new FormData();
  form.append("audio", audio, "clip");
  try {
    const response = await fetch("/api/transcribe", {
      method: "POST",
      body: form,
      signal,
    });
    if (!response.ok) return null;
    return ((await response.json()) as PostTranscribeResponse).text;
  } catch (error) {
    if (signal.aborted) throw error;
    return null;
  }
}

type Answer = PostVoiceResponse & { ends: boolean };

/** WorkBot's next line, from `POST /api/voice`; a failure is the sorry line. */
async function answer(
  turns: readonly Turn[],
  signal: AbortSignal,
): Promise<Answer> {
  try {
    const response = await fetch("/api/voice", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ turns }),
      signal,
    });
    if (!response.ok) return { say: sorry, request: null, ends: true };
    const body = (await response.json()) as PostVoiceResponse;
    return { ...body, ends: body.request !== null };
  } catch (error) {
    if (signal.aborted) throw error;
    return { say: sorry, request: null, ends: true };
  }
}

const status: Record<VoiceState, string> = {
  idle: "Not in a call",
  listening: "Listening",
  thinking: "Thinking",
  speaking: "Speaking",
};

/** Bar heights, in pixels, for the waveform. */
const bars = [10, 18, 28, 16, 24, 32, 20, 12, 26, 18, 30, 14];

/**
 * A call with WorkBot: it records the caller through the microphone, has each
 * utterance transcribed, and speaks its lines where the browser can; it takes
 * typed words everywhere. The call's rules live in `next` from
 * `@/lib/voice-model`; this component only feeds it.
 */
export function VoiceLine({ canHear }: { canHear: boolean }) {
  const [voice, dispatch] = useReducer(next, idle);
  const [filed, setFiled] = useState<PostVoiceResponse["request"]>(null);
  const [mic, setMic] = useState<"on" | "off" | "blocked">("off");
  const [transcribing, setTranscribing] = useState(false);
  const [misheard, setMisheard] = useState(false);
  const [typed, setTyped] = useState("");
  const listener = useRef<Listener | null>(null);
  const transcription = useRef<AbortController | null>(null);
  const speaker = useRef<Speaker | null>(null);
  // Set when WorkBot's line is the last of the call: the filing or the sorry.
  const ending = useRef(false);

  function hear(text: string) {
    // Words over WorkBot's last line end the call: the request is filed, or
    // the turn failed, so there's nothing left to answer.
    if (ending.current) return end();
    setMisheard(false);
    dispatch({
      type: "heard",
      text: text.slice(0, maxTurnLength),
      final: true,
    });
  }

  function begin() {
    ending.current = false;
    setFiled(null);
    setMisheard(false);
    dispatch({ type: "start" });
  }

  /** Drops the utterance being transcribed: the call ended, or moved on. */
  function dropTranscription() {
    transcription.current?.abort();
    transcription.current = null;
    setTranscribing(false);
  }

  function end() {
    ending.current = false;
    listener.current?.stop();
    listener.current = null;
    dropTranscription();
    setMic("off");
    dispatch({ type: "stop" });
  }
  // Effects end the call too, without running again when `end` is remade.
  const endCall = useEffectEvent(end);

  /** Has one utterance transcribed, then takes what it says as a turn. */
  function heardClip(audio: Blob) {
    const controller = new AbortController();
    transcription.current = controller;
    setTranscribing(true);
    setMisheard(false);
    transcribe(audio, controller.signal).then(
      (text) => {
        // Dropped meanwhile: the caller typed or hung up.
        if (transcription.current !== controller) return;
        transcription.current = null;
        setTranscribing(false);
        if (text === null) return setMisheard(true);
        // Nothing made out, such as a cough: listen again, adding no turn.
        if (text) hear(text);
      },
      // Aborted: the caller hung up while it was transcribed.
      () => {},
    );
  }

  function call() {
    begin();
    const ears = canHear ? microphone() : null;
    if (!ears) return setMic("blocked");
    listener.current = ears;
    setMic("on");
    ears.start(heardClip, () => {
      listener.current = null;
      setMic("blocked");
    });
  }

  function send(event: FormEvent) {
    event.preventDefault();
    // Enter still submits while WorkBot thinks, and Send stays on over its
    // last line: keep the words in the field for later.
    if (!typed.trim() || voice.state === "thinking" || ending.current) return;
    if (voice.state === "idle") begin();
    dropTranscription();
    hear(typed);
    setTyped("");
  }

  // The microphone goes off with the page.
  useEffect(() => () => endCall(), []);

  // Records only while WorkBot listens and nothing is being transcribed, so
  // it never hears its own lines.
  useEffect(() => {
    const ears = listener.current;
    if (voice.state === "listening" && !transcribing) ears?.listen();
    else ears?.pause();
  }, [voice.state, transcribing, mic]);

  useEffect(() => {
    if (voice.state !== "thinking") return;
    const controller = new AbortController();
    answer(voice.turns, controller.signal).then(
      ({ say, request, ends }) => {
        ending.current = ends;
        if (request) setFiled(request);
        dispatch({ type: "reply", text: say });
      },
      // Aborted: the caller hung up while WorkBot thought.
      () => {},
    );
    return () => controller.abort();
  }, [voice.state, voice.turns]);

  useEffect(() => {
    if (voice.state !== "speaking") return;
    speaker.current ??= webSpeechSpeaker();
    const mouth = speaker.current;
    // Cancelling a line resolves its `speak`: only the line still being said
    // may move the call on.
    let current = true;
    (mouth?.speak(voice.turns.at(-1)!.text) ?? Promise.resolve()).then(() => {
      if (current) dispatch({ type: "spoken" });
    });
    // Runs when the line ends, when the caller cuts in, and on hang-up.
    return () => {
      current = false;
      mouth?.stop();
      if (ending.current) endCall();
    };
  }, [voice.state, voice.turns]);

  const live = voice.state !== "idle";
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <Badge variant={live ? "default" : "outline"} aria-live="polite">
          {status[voice.state]}
        </Badge>
        {live ? (
          <div className="flex gap-2">
            {voice.state === "speaking" && (
              // Its line ends early, and the call listens again.
              <Button
                variant="outline"
                onClick={() => dispatch({ type: "spoken" })}
              >
                Interrupt
              </Button>
            )}
            <Button variant="destructive" onClick={end}>
              Hang up
            </Button>
          </div>
        ) : (
          <Button onClick={call}>Start the call</Button>
        )}
      </div>

      <div
        aria-hidden
        data-moving={
          voice.state === "listening" && mic === "on" && !transcribing
        }
        className="group flex h-10 items-center justify-center gap-1"
      >
        {bars.map((height, index) => (
          <span
            key={index}
            style={{ height, animationDelay: `${index * 90}ms` }}
            className="w-1.5 scale-y-15 rounded-full bg-foreground/60 group-data-[moving=true]:motion-safe:animate-wave"
          />
        ))}
      </div>

      {mic === "blocked" && (
        <p className="text-sm text-muted-foreground">
          This browser can&apos;t listen, or the microphone is off: type what
          happened instead.
        </p>
      )}

      {misheard && (
        <p className="text-sm text-muted-foreground">
          Couldn&apos;t make that out. Say it again, or type it.
        </p>
      )}

      <ol className="flex flex-col gap-3" aria-label="Transcript">
        {voice.turns.map((turn, index) => (
          <li
            key={index}
            className={cn(
              "text-sm leading-6 break-words whitespace-pre-wrap",
              turn.speaker === "caller"
                ? "ml-auto max-w-[85%] rounded-lg bg-muted px-3 py-2"
                : "mr-auto max-w-[85%]",
            )}
          >
            {turn.text}
          </li>
        ))}
        {transcribing && (
          <li className="ml-auto max-w-[85%] rounded-lg bg-muted/50 px-3 py-2 text-sm leading-6 text-muted-foreground italic">
            Transcribing…
          </li>
        )}
      </ol>

      {filed && (
        <Card>
          <CardContent className="text-sm leading-6">
            Filed with the {filed.team} team as{" "}
            <span className="font-medium">{filed.title}</span>
          </CardContent>
          <CardFooter>
            <Link
              href={`/requests/${filed.id}`}
              className={buttonVariants({ variant: "outline", size: "sm" })}
            >
              Open the request
            </Link>
          </CardFooter>
        </Card>
      )}

      <form onSubmit={send} className="flex gap-2">
        <Input
          aria-label="Or type what happened"
          placeholder="Or type what happened"
          value={typed}
          maxLength={maxTurnLength}
          onChange={(event) => setTyped(event.target.value)}
        />
        <Button
          type="submit"
          variant="outline"
          disabled={voice.state === "thinking" || !typed.trim()}
        >
          Send
        </Button>
      </form>
    </div>
  );
}
