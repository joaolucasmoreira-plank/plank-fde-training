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

import type { PostVoiceResponse } from "@/app/api/voice/types";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardContent, CardFooter } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  idle,
  maxTurnLength,
  next,
  type Turn,
  type VoiceState,
} from "@/lib/voice-model";

/** Hears the caller: `on` gets the latest words and whether they're final. */
export type Listener = {
  start(
    on: (text: string, final: boolean) => void,
    /** The browser refused the microphone, or has no speech service. */
    blocked: () => void,
  ): void;
  stop(): void;
};

/** Says WorkBot's lines: `speak` resolves when the line ends or is cut off. */
export type Speaker = { speak(text: string): Promise<void>; stop(): void };

/** The part of the Web Speech API's recognizer the listener uses. */
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  onresult:
    | ((event: {
        resultIndex: number;
        results: SpeechRecognitionResultList;
      }) => void)
    | null;
  onerror: ((event: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  abort(): void;
};
type RecognitionWindow = {
  SpeechRecognition?: new () => Recognition;
  webkitSpeechRecognition?: new () => Recognition;
};

/** The browser's speech recognizer as a Listener, or null without one. */
export function webSpeechListener(): Listener | null {
  const speech = window as RecognitionWindow;
  const Recognizer = speech.SpeechRecognition ?? speech.webkitSpeechRecognition;
  if (!Recognizer) return null;
  let current: Recognition | null = null;
  return {
    start(on, blocked) {
      const recognition = new Recognizer();
      recognition.continuous = true;
      recognition.interimResults = true;
      // One event can finish a sentence and start the next: pass on every
      // result from the first that changed, so no finished words are lost.
      recognition.onresult = ({ resultIndex, results }) => {
        for (let i = resultIndex; i < results.length; i++) {
          on(results[i][0].transcript, results[i].isFinal);
        }
      };
      // A pause or a stop is part of a call; any other error, such as a
      // refused or missing microphone, would fail again on every restart.
      recognition.onerror = ({ error }) => {
        if (error === "no-speech" || error === "aborted") return;
        current = null;
        blocked();
      };
      // The recognizer stops after a pause, even in continuous mode: start it
      // again until the call stops.
      recognition.onend = () => {
        if (current === recognition) recognition.start();
      };
      current = recognition;
      recognition.start();
    },
    stop() {
      const recognition = current;
      current = null;
      recognition?.abort();
    },
  };
}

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
 * A call with WorkBot: it listens through the microphone and speaks its lines
 * where the browser can, and takes typed words everywhere. The call's rules
 * live in `next` from `@/lib/voice-model`; this component only feeds it.
 */
export function VoiceLine() {
  const [voice, dispatch] = useReducer(next, idle);
  const [filed, setFiled] = useState<PostVoiceResponse["request"]>(null);
  const [mic, setMic] = useState<"on" | "off" | "blocked">("off");
  const [typed, setTyped] = useState("");
  const listener = useRef<Listener | null>(null);
  const speaker = useRef<Speaker | null>(null);
  // Set when WorkBot's line is the last of the call: the filing or the sorry.
  const ending = useRef(false);

  function hear(text: string, final: boolean) {
    // Words over WorkBot's last line end the call: the request is filed, or
    // the turn failed, so there's nothing left to answer.
    if (ending.current) return end();
    dispatch({ type: "heard", text: text.slice(0, maxTurnLength), final });
  }

  function begin() {
    ending.current = false;
    setFiled(null);
    dispatch({ type: "start" });
  }

  function end() {
    ending.current = false;
    listener.current?.stop();
    listener.current = null;
    setMic("off");
    dispatch({ type: "stop" });
  }
  // Effects end the call too, without running again when `end` is remade.
  const endCall = useEffectEvent(end);

  function call() {
    begin();
    const ears = webSpeechListener();
    if (!ears) return setMic("blocked");
    listener.current = ears;
    setMic("on");
    ears.start(hear, () => {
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
    hear(typed, true);
    setTyped("");
  }

  // The microphone goes off with the page.
  useEffect(() => () => endCall(), []);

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
          <Button variant="destructive" onClick={end}>
            Hang up
          </Button>
        ) : (
          <Button onClick={call}>Start the call</Button>
        )}
      </div>

      <div
        aria-hidden
        data-moving={voice.state === "listening" && mic === "on"}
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
        {voice.interim && (
          <li className="ml-auto max-w-[85%] rounded-lg bg-muted/50 px-3 py-2 text-sm leading-6 text-muted-foreground italic">
            {voice.interim}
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
