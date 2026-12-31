import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

import { RequestRecordings } from "@/components/request-recordings";
import type { RecordingSummary } from "@/lib/recordings";

// The forms' actions are bound to the request's and each recording's id.
const bind = vi.hoisted(() => vi.fn(() => async () => ({})));
vi.mock("@/lib/requests/actions", () => ({
  attachRecording: { bind },
  askAboutRecording: { bind },
}));

const requestId = "5b0c3f1e-6a4d-4a8e-9f2b-1c2d3e4f5a6b";

const recording: RecordingSummary = {
  id: "0e1f2a3b-4c5d-4e6f-8a9b-0c1d2e3f4a5b",
  requestId,
  name: "refund-walkthrough.mp4",
  seconds: 74.6,
  frames: 3,
  readUpTo: null,
  summary: [
    { from: 0, to: 2, text: "Login page" },
    { from: 4, to: 4, text: "Refund form with an error" },
  ],
  createdAt: "2026-12-16T15:42:00.000Z",
};

describe("RequestRecordings", () => {
  it("shows a recording without its question box to someone who can't change the request", () => {
    const markup = renderToStaticMarkup(
      <RequestRecordings
        canChange={false}
        requestId={requestId}
        recordings={[recording]}
      />,
    );

    expect(markup).toContain("refund-walkthrough.mp4</h3>");
    expect(markup).not.toMatch(/<(form|button|input|textarea)/);
  });

  it("says there are none yet and offers to attach one", () => {
    const markup = renderToStaticMarkup(
      <RequestRecordings canChange requestId={requestId} recordings={[]} />,
    );

    expect(markup).toMatch(/<h2[^>]*>Recordings<\/h2>/);
    expect(markup).toContain("None yet.");
    expect(markup).toContain("Attach a recording</button>");
    expect(markup).not.toContain("Ask about this recording");
    expect(bind).toHaveBeenCalledWith(null, requestId);
  });

  it("shows each recording's name, length, when it was read, timeline and question box", () => {
    const markup = renderToStaticMarkup(
      <RequestRecordings
        canChange
        requestId={requestId}
        recordings={[
          recording,
          { ...recording, id: "other", name: "two.webm" },
        ]}
      />,
    );

    expect(markup).toContain("2 on this request");
    expect(markup).toContain("refund-walkthrough.mp4</h3>");
    expect(markup).toContain(
      '1:14 · read <time dateTime="2026-12-16T15:42:00.000Z">16 Dec 2026, 15:42 UTC</time>',
    );
    expect(markup).toMatch(/0:00–0:02<\/span><span>Login page/);
    expect(markup).toMatch(/0:04–0:04<\/span><span>Refund form with an error/);
    expect(markup).toContain('aria-label="Ask about this recording"');
    expect(markup).toContain("Ask</button>");
    expect(markup).not.toContain("WorkBot read the first");
    expect(bind).toHaveBeenCalledWith(null, recording.id);
  });

  it("says where reading stopped when the recording gave the most frames", () => {
    const markup = renderToStaticMarkup(
      <RequestRecordings
        canChange
        requestId={requestId}
        recordings={[{ ...recording, seconds: 250, frames: 90, readUpTo: 180 }]}
      />,
    );

    expect(markup).toContain("WorkBot read the first 3:00.");
  });

  it("counts a single recording", () => {
    const markup = renderToStaticMarkup(
      <RequestRecordings
        canChange
        requestId={requestId}
        recordings={[recording]}
      />,
    );

    expect(markup).toContain("1 on this request");
  });
});
