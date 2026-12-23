import { describe, expect, it } from "vitest";

import { answeredBy, usageOf } from "./models";

const asked = { modelId: "claude-haiku-5-5" };

describe("answeredBy", () => {
  it("is the model the response names, when we list it", () => {
    const by = (modelId?: string) =>
      answeredBy({ response: { modelId } }, asked);

    expect(by("claude-sonnet-5-5")).toBe("claude-sonnet-5-5");
    expect(by("some-new-name")).toBe("claude-haiku-5-5");
    expect(by()).toBe("claude-haiku-5-5");
    expect(answeredBy({}, "claude-haiku-5-5")).toBe("claude-haiku-5-5");
  });
});

describe("usageOf", () => {
  it("gives a call's tokens with the model that answered, 0 for none reported", () => {
    expect(
      usageOf(
        {
          usage: { inputTokens: 10, outputTokens: 5 },
          response: { modelId: "gemini-3.5-flash-lite" },
        },
        asked,
      ),
    ).toEqual({
      model: "gemini-3.5-flash-lite",
      inputTokens: 10,
      outputTokens: 5,
    });
    expect(usageOf({}, asked)).toEqual({
      model: "claude-haiku-5-5",
      inputTokens: 0,
      outputTokens: 0,
    });
  });
});
