// Plain decisions the chat page makes, kept out of its components so they
// can be tested without a browser.

/** How close to the bottom, in pixels, still counts as reading the end. */
export const FOLLOW_THRESHOLD = 48;

/** Whether a scrolled list is at its end, so new text should keep it there. */
export function isNearBottom(
  list: { scrollHeight: number; scrollTop: number; clientHeight: number },
  threshold = FOLLOW_THRESHOLD,
): boolean {
  return list.scrollHeight - list.scrollTop - list.clientHeight <= threshold;
}

/**
 * Whether a key press in the message box sends the message: Enter alone does;
 * Shift+Enter adds a new line, and Enter that ends an input method's
 * composition (Japanese, Chinese, ...) only confirms the text.
 */
export function sendsOnEnter(key: {
  key: string;
  shiftKey: boolean;
  isComposing: boolean;
  keyCode: number;
}): boolean {
  return (
    key.key === "Enter" &&
    !key.shiftKey &&
    !key.isComposing &&
    // Safari ends the composition before this keydown, so isComposing is
    // already false; 229 still marks the key as the input method's.
    key.keyCode !== 229
  );
}

/** What a tool call is doing, as its card labels it. */
export type ToolState = "Running" | "Stopped" | "Done" | "Failed" | "Denied";

/**
 * The label for a tool part's AI SDK state. A call without a result is
 * Running while its reply streams (`live`), and Stopped once the reply ended
 * without one: Stop was pressed, or the connection dropped.
 */
export function toolState(state: string, live: boolean): ToolState {
  switch (state) {
    case "output-available":
      return "Done";
    case "output-error":
      return "Failed";
    case "output-denied":
      return "Denied";
    default:
      // input-streaming, input-available and the approval states: the
      // call hasn't finished.
      return live ? "Running" : "Stopped";
  }
}

/** What the chat says when no model answers. The reason stays in the server's log. */
export const modelUnreachable = (assistant: string) =>
  `${assistant} cannot reach its model right now. Try again in a minute.`;

/** What the page says when a reply fails, and what it offers, if anything helps. */
export type ChatError = { text: string; offer?: "retry" | "sign-in" };

/**
 * The message for an error useChat reports. A refused request carries the
 * route's status code (an APICallError), and a model that didn't answer its
 * own sentence; anything else, such as a dropped connection, gets the generic
 * message.
 */
export function chatErrorMessage(error: unknown, assistant: string): ChatError {
  const status =
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  switch (status) {
    case 401:
      return { text: "Your session ended. Sign in again.", offer: "sign-in" };
    case 413:
      return {
        text: "This conversation is too long. Reload the page to start a new one.",
      };
    case 429:
      return {
        text: "You've sent a lot of messages. Try again in a few minutes.",
        offer: "retry",
      };
    case 503:
      return {
        text: `${assistant} isn't available right now.`,
        offer: "retry",
      };
    default:
      return {
        text:
          error instanceof Error &&
          error.message === modelUnreachable(assistant)
            ? error.message
            : "Something went wrong. Try again.",
        offer: "retry",
      };
  }
}

/** A tool's input or output as text: strings as they are, the rest as JSON. */
export function showValue(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === undefined) return "";
  try {
    return JSON.stringify(value, null, 2) ?? String(value);
  } catch {
    return String(value);
  }
}

export const INPUT_SUMMARY_LENGTH = 60;

/**
 * A tool call's input in one line, for its card's header: the input's first
 * string value, such as find's query or cat's path, with its spaces
 * collapsed and cut at INPUT_SUMMARY_LENGTH characters. Empty when the input
 * holds no string.
 */
export function inputSummary(input: unknown): string {
  if (typeof input !== "object" || input === null) return "";
  const text = Object.values(input).find(
    (value): value is string =>
      typeof value === "string" && value.trim() !== "",
  );
  if (text === undefined) return "";
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > INPUT_SUMMARY_LENGTH
    ? `${line.slice(0, INPUT_SUMMARY_LENGTH - 1)}…`
    : line;
}

/** The draft a tool that writes tickets prepared, from its answer, or undefined. */
export function draftOf(
  tool: string,
  output: unknown,
): { id: string; preview: string } | undefined {
  if (tool !== "file_ticket" && tool !== "comment_on_ticket") return undefined;
  try {
    const { draft, preview } = JSON.parse(String(output));
    return typeof draft === "string" && typeof preview === "string"
      ? { id: draft, preview }
      : undefined;
  } catch {
    return undefined; // a sentence, such as that the key was used
  }
}
