import { APICallError } from "ai";
import { describe, expect, it } from "vitest";

import {
  chatErrorMessage,
  isNearBottom,
  sendsOnEnter,
  showValue,
  toolState,
} from "./chat-view";

const refused = (statusCode: number) =>
  new APICallError({
    message: "refused",
    url: "/api/chat",
    requestBodyValues: {},
    statusCode,
  });

describe("chatErrorMessage", () => {
  it("asks to sign in again on 401", () => {
    expect(chatErrorMessage(refused(401))).toEqual({
      text: "Your session ended. Sign in again.",
      signIn: true,
    });
  });

  it.each([
    [413, "too long"],
    [429, "Try again in a few minutes"],
    [503, "isn't available right now"],
    [500, "Something went wrong"],
  ])("explains %i", (status, text) => {
    const message = chatErrorMessage(refused(status));
    expect(message.text).toContain(text);
    expect(message.signIn).toBe(false);
  });

  it("gives the generic message for an error without a status", () => {
    expect(chatErrorMessage(new TypeError("Failed to fetch")).text).toBe(
      "Something went wrong. Try again.",
    );
    expect(chatErrorMessage(undefined).text).toBe(
      "Something went wrong. Try again.",
    );
  });
});

describe("toolState", () => {
  it.each([
    ["input-streaming", "Running"],
    ["input-available", "Running"],
    ["approval-requested", "Running"],
    ["approval-responded", "Running"],
    ["output-available", "Done"],
    ["output-error", "Failed"],
    ["output-denied", "Denied"],
  ])("labels %s as %s while the reply streams", (state, label) => {
    expect(toolState(state, true)).toBe(label);
  });

  it.each(["input-streaming", "input-available"])(
    "labels %s as Stopped once the reply ended without a result",
    (state) => {
      expect(toolState(state, false)).toBe("Stopped");
    },
  );

  it("keeps a finished call's label after the reply ends", () => {
    expect(toolState("output-available", false)).toBe("Done");
    expect(toolState("output-error", false)).toBe("Failed");
  });
});

describe("isNearBottom", () => {
  const list = (scrollTop: number) => ({
    scrollHeight: 1000,
    clientHeight: 400,
    scrollTop,
  });

  it("counts the end and up to 48px above it as the bottom", () => {
    expect(isNearBottom(list(600))).toBe(true);
    expect(isNearBottom(list(552))).toBe(true);
  });

  it("stops following once the reader scrolls further up", () => {
    expect(isNearBottom(list(551))).toBe(false);
    expect(isNearBottom(list(0))).toBe(false);
  });
});

describe("sendsOnEnter", () => {
  const key = (
    k: string,
    shiftKey = false,
    isComposing = false,
    keyCode = 13,
  ) => ({ key: k, shiftKey, isComposing, keyCode });

  it("sends on Enter", () => {
    expect(sendsOnEnter(key("Enter"))).toBe(true);
  });

  it("adds a line on Shift+Enter, and only confirms text on Enter while composing", () => {
    expect(sendsOnEnter(key("Enter", true))).toBe(false);
    expect(sendsOnEnter(key("Enter", false, true))).toBe(false);
    // Safari: the composition has ended, but the key still belongs to it.
    expect(sendsOnEnter(key("Enter", false, false, 229))).toBe(false);
    expect(sendsOnEnter(key("a"))).toBe(false);
  });
});

describe("showValue", () => {
  it("keeps strings and prints the rest as JSON", () => {
    expect(showValue("7006652")).toBe("7006652");
    expect(showValue({ expression: "1234 * 5678" })).toBe(
      '{\n  "expression": "1234 * 5678"\n}',
    );
    expect(showValue(undefined)).toBe("");
  });
});
