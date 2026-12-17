import { afterEach, describe, expect, it, vi } from "vitest";

import {
  endOfUtterance,
  endSilenceMs,
  maxUtteranceMs,
  microphone,
  speechLevel,
} from "./recorder";

const loud = speechLevel * 4;
const quiet = speechLevel / 4;

describe("endOfUtterance", () => {
  it("keeps recording through silence until the caller speaks", () => {
    const judge = endOfUtterance(0);

    expect(judge(quiet, 100)).toBe("record");
    expect(judge(quiet, 5000)).toBe("record");
  });

  it("sends once the caller has spoken and kept quiet for the pause", () => {
    const judge = endOfUtterance(0);

    expect(judge(loud, 1000)).toBe("record");
    expect(judge(quiet, 1000 + endSilenceMs - 100)).toBe("record");
    // Talking again restarts the pause.
    expect(judge(loud, 1000 + endSilenceMs - 50)).toBe("record");
    expect(judge(quiet, 1000 + endSilenceMs)).toBe("record");
    expect(judge(quiet, 1000 + 2 * endSilenceMs - 50)).toBe("send");
  });

  it("sends at the longest utterance, even while the caller talks", () => {
    const judge = endOfUtterance(0);

    expect(judge(loud, 1000)).toBe("record");
    expect(judge(loud, maxUtteranceMs - 100)).toBe("record");
    expect(judge(loud, maxUtteranceMs)).toBe("send");
  });

  it("drops a recording in which nobody spoke, at the longest utterance", () => {
    const judge = endOfUtterance(0);

    expect(judge(quiet, maxUtteranceMs - 100)).toBe("record");
    expect(judge(quiet, maxUtteranceMs)).toBe("drop");
  });
});

describe("microphone", () => {
  afterEach(() => vi.unstubAllGlobals());

  /** Stubs the browser's audio APIs; `getUserMedia` answers with `answer`. */
  function fakeBrowser(answer: Promise<MediaStream>) {
    const contexts: { close: ReturnType<typeof vi.fn> }[] = [];
    class FakeAudioContext {
      close = vi.fn(async () => {});
      resume = vi.fn(async () => {});
      constructor() {
        contexts.push(this);
      }
      createAnalyser() {
        return { fftSize: 0, getFloatTimeDomainData() {} };
      }
      createMediaStreamSource() {
        return { connect() {} };
      }
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    vi.stubGlobal("MediaRecorder", class {});
    vi.stubGlobal("navigator", {
      mediaDevices: { getUserMedia: () => answer },
    });
    return contexts;
  }

  function fakeTrack() {
    const track = new EventTarget() as EventTarget & { stop: () => void };
    track.stop = vi.fn();
    return track;
  }

  it("closes the audio context when the microphone is refused", async () => {
    const contexts = fakeBrowser(Promise.reject(new Error("denied")));
    const blocked = vi.fn();

    microphone()!.start(() => {}, blocked);
    await vi.waitFor(() => expect(blocked).toHaveBeenCalledOnce());

    expect(contexts[0].close).toHaveBeenCalledOnce();
  });

  it("closes everything and reports blocked when the microphone goes away mid-call", async () => {
    const track = fakeTrack();
    const stream = { getTracks: () => [track] } as unknown as MediaStream;
    const contexts = fakeBrowser(Promise.resolve(stream));
    const blocked = vi.fn();

    microphone()!.start(() => {}, blocked);
    await Promise.resolve();
    await Promise.resolve();
    track.dispatchEvent(new Event("ended"));

    expect(blocked).toHaveBeenCalledOnce();
    expect(track.stop).toHaveBeenCalledOnce();
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });

  it("doesn't report blocked after the call hung up", async () => {
    let refuse: (error: Error) => void = () => {};
    const contexts = fakeBrowser(
      new Promise<MediaStream>((_, reject) => (refuse = reject)),
    );
    const blocked = vi.fn();

    const ears = microphone()!;
    ears.start(() => {}, blocked);
    ears.stop();
    refuse(new Error("denied"));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(blocked).not.toHaveBeenCalled();
    expect(contexts[0].close).toHaveBeenCalledOnce();
  });
});
