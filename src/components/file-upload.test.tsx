// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FileText } from "lucide-react";

import { FileUpload } from "@/components/file-upload";
import { maxUploadBytes, type UploadState } from "@/lib/upload";

const action =
  vi.fn<(previous: UploadState, formData: FormData) => Promise<UploadState>>();
let root: Root;
let host: HTMLElement;

beforeEach(() => {
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  act(() =>
    root.render(
      <FileUpload
        action={action}
        name="document"
        accept=".pdf,image/png,image/jpeg,image/webp"
        align="start"
        label="File it from a document"
        pending="Reading the document…"
        icon={<FileText aria-hidden />}
      />,
    ),
  );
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

/** Chooses files of these sizes in the hidden picker. */
async function choose(...sizes: number[]) {
  const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
  const picked = new DataTransfer();
  sizes.forEach((size, i) =>
    picked.items.add(
      new File([new Uint8Array(size)], `invoice-${i}.pdf`, {
        type: "application/pdf",
      }),
    ),
  );
  input.files = picked.files;
  await act(async () => {
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await settle();
}

const message = () => host.querySelector("[aria-live]")!.textContent;

describe("FileUpload", () => {
  it("opens the picker for the accepted types from its button", () => {
    const input = host.querySelector<HTMLInputElement>('input[type="file"]')!;
    const click = vi.spyOn(input, "click").mockImplementation(() => {});

    const button = host.querySelector("button")!;
    expect(button.textContent).toBe("File it from a document");
    expect(button.type).toBe("button");
    act(() => button.click());

    expect(click).toHaveBeenCalledOnce();
    expect(input.accept).toBe(".pdf,image/png,image/jpeg,image/webp");
  });

  it("submits the chosen file straight away", async () => {
    action.mockResolvedValueOnce({});

    await choose(1000);

    expect(action).toHaveBeenCalledOnce();
    const sent = action.mock.calls[0][1].get("document") as File;
    expect(sent.size).toBe(1000);
    expect(message()).toBe("");
  });

  it("refuses a file over 4 MB without sending it", async () => {
    await choose(maxUploadBytes + 1);

    expect(action).not.toHaveBeenCalled();
    expect(message()).toBe("That file is over 4 MB. Choose a smaller one.");
  });

  it("shows why the server refused it", async () => {
    action.mockResolvedValueOnce({
      error: "WorkBot couldn't read this document.",
    });

    await choose(1000);

    expect(message()).toBe("WorkBot couldn't read this document.");
  });
});

/** Answers the first file with an error, holds the second, then answers it. */
async function errorClearsWhileReading(...sizes: number[]) {
  const words = "WorkBot couldn't read this document.";
  action.mockResolvedValueOnce({ error: words });
  await choose(...sizes);
  expect(message()).toBe(words);

  let finish!: (state: UploadState) => void;
  action.mockReturnValueOnce(new Promise((resolve) => (finish = resolve)));
  await choose(...sizes);
  expect(message()).toBe("");

  await act(async () => finish({ error: words }));
  await settle();
  expect(message()).toBe(words);
}

describe("FileUpload while reading a new file", () => {
  it("clears the earlier error, then shows the new one even with the same words", () =>
    errorClearsWhileReading(1000));

  it("does the same with several files", async () => {
    act(() =>
      root.render(
        <FileUpload
          action={action}
          name="documents"
          accept=".pdf"
          multiple={3}
          label="Upload documents"
          pending="Uploading…"
          icon={<FileText aria-hidden />}
        />,
      ),
    );
    await errorClearsWhileReading(1000, 2000);
  });
});

describe("FileUpload with multiple", () => {
  beforeEach(() => {
    act(() =>
      root.render(
        <FileUpload
          action={action}
          name="documents"
          accept=".pdf"
          multiple={3}
          label="Upload documents"
          pending="Uploading…"
          icon={<FileText aria-hidden />}
        />,
      ),
    );
  });

  it("lets the picker take several files and submits them together", async () => {
    action.mockResolvedValueOnce({});
    expect(
      host.querySelector<HTMLInputElement>('input[type="file"]')!.multiple,
    ).toBe(true);

    await choose(1000, 2000, 3000);

    expect(action).toHaveBeenCalledOnce();
    const sent = action.mock.calls[0][1].getAll("documents") as File[];
    expect(sent.map((file) => file.size)).toEqual([1000, 2000, 3000]);
  });

  it("refuses more files than it takes without sending them", async () => {
    await choose(1, 1, 1, 1);

    expect(action).not.toHaveBeenCalled();
    expect(message()).toBe("Choose at most 3 files at a time.");
  });

  it("refuses files that come to over 4 MB together without sending them", async () => {
    await choose(maxUploadBytes / 2, maxUploadBytes / 2 + 1);

    expect(action).not.toHaveBeenCalled();
    expect(message()).toBe("These files come to over 4 MB. Choose fewer.");
  });
});
