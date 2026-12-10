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

/** What the page says when a reply fails, and whether to offer signing in. */
export type ChatError = { text: string; signIn: boolean };

/**
 * The message for an error useChat reports. A refused request carries the
 * route's status code (an APICallError); anything else, such as a dropped
 * connection, gets the generic message.
 */
export function chatErrorMessage(error: unknown): ChatError {
  const status =
    typeof error === "object" &&
    error !== null &&
    "statusCode" in error &&
    typeof error.statusCode === "number"
      ? error.statusCode
      : undefined;
  switch (status) {
    case 401:
      return { text: "Your session ended. Sign in again.", signIn: true };
    case 413:
      return {
        text: "This conversation is too long. Reload the page to start a new one.",
        signIn: false,
      };
    case 429:
      return {
        text: "You've sent a lot of messages. Try again in a few minutes.",
        signIn: false,
      };
    case 503:
      return { text: "WorkBot isn't available right now.", signIn: false };
    default:
      return { text: "Something went wrong. Try again.", signIn: false };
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
