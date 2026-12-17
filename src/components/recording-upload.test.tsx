// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { RecordingUpload } from "@/components/recording-upload";
import { maxRecordingBytes } from "@/lib/recording-size";
import type { AttachRecordingState } from "@/lib/requests/actions";

const action =
  vi.fn<
    (
      previous: AttachRecordingState,
      formData: FormData,
    ) => Promise<AttachRecordingState>
  >();
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() => root.render(<RecordingUpload action={action} />));
  // happy-dom's requestSubmit() names the form itself as the submitter,
  // which its own FormData then refuses; a browser names none.
  const form = host.querySelector("form")!;
  vi.spyOn(form, "requestSubmit").mockImplementation(() => {
    form.dispatchEvent(
      new SubmitEvent("submit", { bubbles: true, cancelable: true }),
    );
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.innerHTML = "";
  action.mockReset();
});

/** Lets the action and React's updates settle. */
async function settle() {
  await act(async () => {
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
  });
}

/** Chooses a file of `size` bytes in the hidden picker. */
async function choose(size: number) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const file = new File([new Uint8Array(size)], "walk.mp4", {
    type: "video/mp4",
  });
  const picked = new DataTransfer();
  picked.items.add(file);
  input.files = picked.files;
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

const message = () => host.querySelector("[aria-live]")!.textContent;

describe("RecordingUpload", () => {
  it("opens the picker for videos from the Attach a recording button", () => {
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, "click").mockImplementation(() => {});

    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("Attach a recording");
    expect(button.type).toBe("button");
    act(() => button.click());

    expect(click).toHaveBeenCalledOnce();
    expect(input.accept).toBe("video/*");
  });

  it("submits the chosen file straight away", async () => {
    action.mockResolvedValueOnce({});

    await choose(1000);

    expect(action).toHaveBeenCalledOnce();
    const sent = action.mock.calls[0][1].get("recording") as File;
    expect(sent.size).toBe(1000);
    expect(message()).toBe("");
  });

  it("refuses a file over 4 MB without sending it", async () => {
    await choose(maxRecordingBytes + 1);

    expect(action).not.toHaveBeenCalled();
    expect(message()).toBe(
      "That recording is over 4 MB. Attach a shorter one.",
    );
  });

  it("shows why the server refused it", async () => {
    action.mockResolvedValueOnce({
      error: "WorkBot couldn't read this file as a video.",
    });

    await choose(1000);

    expect(message()).toBe("WorkBot couldn't read this file as a video.");
  });
});
