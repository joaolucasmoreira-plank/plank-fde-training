// The voice line's ears: records the caller through the microphone, one
// utterance at a time, and hands each recording on to be transcribed. An
// utterance ends after a pause once the caller has spoken, or at 30 seconds.
// It runs in the browser only.

/** Hears the caller, one utterance at a time. */
export type Listener = {
  /**
   * Opens the microphone: `clip` gets each utterance's audio, and `blocked`
   * runs if the browser refuses the microphone or has none.
   */
  start(clip: (audio: Blob) => void, blocked: () => void): void;
  /** Records the next utterance; does nothing while one is recording. */
  listen(): void;
  /** Stops recording and drops what it had; the microphone stays open. */
  pause(): void;
  /** Closes the microphone. */
  stop(): void;
};

/** Loudness, as the root mean square of the samples (0 to 1), from which the caller is talking. */
export const speechLevel = 0.02;

/** Milliseconds of quiet after talking that end an utterance. */
export const endSilenceMs = 1200;

/** The longest utterance, in milliseconds: /api/transcribe reads 30 seconds. */
export const maxUtteranceMs = 30_000;

/** Milliseconds between loudness checks. */
const tickMs = 100;

/** Keep recording, send the recording, or drop it and start again. */
export type Verdict = "record" | "send" | "drop";

/**
 * Judges a recording begun at `startedAt` from its loudness over time: it
 * sends once the caller has spoken and then kept quiet for `endSilenceMs`,
 * or at `maxUtteranceMs`, and drops one in which nobody spoke.
 */
export function endOfUtterance(startedAt: number) {
  let lastLoud: number | null = null;
  return (level: number, now: number): Verdict => {
    if (level >= speechLevel) lastLoud = now;
    const full = now - startedAt >= maxUtteranceMs;
    if (lastLoud === null) return full ? "drop" : "record";
    return full || now - lastLoud >= endSilenceMs ? "send" : "record";
  };
}

/** The browser's microphone as a Listener, or null without one. */
export function microphone(): Listener | null {
  if (
    typeof MediaRecorder === "undefined" ||
    typeof AudioContext === "undefined" ||
    !navigator.mediaDevices?.getUserMedia
  ) {
    return null;
  }
  let stream: MediaStream | null = null;
  let context: AudioContext | null = null;
  let analyser: AnalyserNode | null = null;
  let recording: { recorder: MediaRecorder; keep: boolean } | null = null;
  let timer: ReturnType<typeof setInterval> | undefined;
  let onClip: (audio: Blob) => void = () => {};
  // Whether to record as soon as the microphone opens, and whether it closed.
  let wanted = false;
  let closed = false;

  function level(from: AnalyserNode): number {
    const samples = new Float32Array(from.fftSize);
    from.getFloatTimeDomainData(samples);
    let sum = 0;
    for (const sample of samples) sum += sample * sample;
    return Math.sqrt(sum / samples.length);
  }

  function record() {
    const from = analyser;
    if (!stream || !from || recording) return;
    // 32 kbps keeps 30 seconds near 120 KB, well under the route's 1 MB.
    const recorder = new MediaRecorder(stream, { audioBitsPerSecond: 32_000 });
    const chunks: Blob[] = [];
    const current = { recorder, keep: false };
    recorder.ondataavailable = ({ data }) => chunks.push(data);
    recorder.onstop = () => {
      // `stop` fires later: drop the clip if the call paused or ended meanwhile.
      if (!current.keep || !wanted || closed) return;
      // Some browsers leave the type blank; the server reads the bytes anyway.
      onClip(new Blob(chunks, { type: recorder.mimeType || "audio/webm" }));
    };
    recorder.start();
    recording = current;
    const judge = endOfUtterance(performance.now());
    timer = setInterval(() => {
      const verdict = judge(level(from), performance.now());
      if (verdict === "record") return;
      end(verdict === "send");
      if (verdict === "drop") record();
    }, tickMs);
  }

  /** Closes the microphone and the audio context; nothing records after. */
  function close() {
    closed = true;
    wanted = false;
    end(false);
    for (const track of stream?.getTracks() ?? []) track.stop();
    void context?.close();
    stream = null;
    context = null;
    analyser = null;
  }

  /** The microphone failed: close everything, then let the call ask for typing. */
  function fail(blocked: () => void) {
    if (closed) return;
    close();
    blocked();
  }

  function end(keep: boolean) {
    clearInterval(timer);
    if (!recording) return;
    recording.keep = keep;
    recording.recorder.stop();
    recording = null;
  }

  return {
    start(clip, blocked) {
      onClip = clip;
      // Made here, in the click that starts the call: Safari keeps a context
      // made later suspended, and it would hear only silence.
      const audio = new AudioContext();
      context = audio;
      void audio.resume();
      navigator.mediaDevices
        .getUserMedia({
          audio: { echoCancellation: true, noiseSuppression: true },
        })
        .then(
          (opened) => {
            // Hung up while the browser asked for the microphone.
            if (closed) {
              for (const track of opened.getTracks()) track.stop();
              return;
            }
            stream = opened;
            // Unplugged, or permission revoked, mid-call.
            for (const track of opened.getTracks()) {
              track.addEventListener("ended", () => fail(blocked));
            }
            analyser = audio.createAnalyser();
            analyser.fftSize = 2048;
            audio.createMediaStreamSource(opened).connect(analyser);
            if (wanted) record();
          },
          () => fail(blocked),
        );
    },
    listen() {
      wanted = true;
      record();
    },
    pause() {
      wanted = false;
      end(false);
    },
    stop: close,
  };
}
