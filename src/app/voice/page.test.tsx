import type { User } from "@/lib/auth";
import { prerender } from "react-dom/static";
import { describe, expect, it, vi } from "vitest";

import VoicePage from "./page";

const requireUser = vi.hoisted(() =>
  vi.fn<(path: string, needed: string) => Promise<User>>(async () => ({
    email: "ana@example.com",
    name: "Ana",
    level: "agent",
  })),
);
vi.mock("@/lib/auth", () => ({ requireUser }));
vi.mock("@/components/voice-line", () => ({
  VoiceLine: () => <div data-voice-line />,
}));

async function render() {
  // A rejected requireUser would log as a render error: keep it quiet.
  const { prelude } = await prerender(<VoicePage />, { onError: () => {} });
  return new Response(prelude).text();
}

describe("/voice", () => {
  it("shows the voice line to a signed-in person", async () => {
    const markup = await render();

    expect(requireUser).toHaveBeenLastCalledWith("/voice", "agent");
    expect(markup).toContain("Voice line</h1>");
    expect(markup).toContain("Interrupt cuts it off.");
    expect(markup).toContain("data-voice-line");
  });

  it("shows no call to a visitor, whom requireUser sends to sign in", async () => {
    requireUser.mockRejectedValueOnce(new Error("NEXT_REDIRECT"));

    const markup = await render();

    expect(markup).not.toContain("data-voice-line");
  });
});
