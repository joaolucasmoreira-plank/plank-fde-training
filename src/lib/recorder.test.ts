import { describe, expect, it } from "vitest";

import {
  endOfUtterance,
  endSilenceMs,
  maxUtteranceMs,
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
