import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { withGitHub } from "./github";

// The token a test sets; src/lib/github.live.test.ts calls the real server.
const settings = vi.hoisted(() => ({
  githubMcpToken: undefined as string | undefined,
}));
vi.mock("@/lib/config", () => ({ config: settings }));

const fetch = vi.fn<typeof globalThis.fetch>();

beforeEach(() => {
  settings.githubMcpToken = "github_pat_test";
  fetch.mockReset();
  vi.stubGlobal("fetch", fetch);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

it("is off without a token, and sends nothing", async () => {
  settings.githubMcpToken = undefined;
  const fn = vi.fn();

  await expect(withGitHub(fn)).rejects.toThrow("GitHub is off.");

  expect(fn).not.toHaveBeenCalled();
  expect(fetch).not.toHaveBeenCalled();
});

it("asks GitHub's server for the issue tools that read, and hides the token when refused", async () => {
  fetch.mockImplementation(
    async () => new Response("unauthorized", { status: 401 }),
  );

  const error = await withGitHub(async () => {}).catch((error) => error);

  const [url, init] = fetch.mock.calls[0];
  expect(String(url)).toBe("https://api.githubcopilot.com/mcp/");
  const headers = new Headers(init?.headers);
  expect(headers.get("authorization")).toBe("Bearer github_pat_test");
  expect(headers.get("x-mcp-toolsets")).toBe("issues");
  expect(headers.get("x-mcp-readonly")).toBe("true");
  expect(error).toBeInstanceOf(Error);
  expect(String(error)).toContain("unauthorized");
  expect(String(error)).not.toContain("github_pat_test");
});

it("connects with the token it's given in place of the app's", async () => {
  fetch.mockImplementation(
    async () => new Response("unauthorized", { status: 401 }),
  );

  await withGitHub(async () => {}, { token: "github_pat_ana" }).catch(() => {});

  const headers = new Headers(fetch.mock.calls[0][1]?.headers);
  expect(headers.get("authorization")).toBe("Bearer github_pat_ana");
});

it("asks for only the 4 tools a write uses, when it may write", async () => {
  fetch.mockImplementation(
    async () => new Response("unauthorized", { status: 401 }),
  );

  await withGitHub(async () => {}, { write: true }).catch(() => {});

  const headers = new Headers(fetch.mock.calls[0][1]?.headers);
  expect(headers.get("x-mcp-tools")).toBe(
    "issue_write,add_issue_comment,list_issues,issue_read",
  );
  expect(headers.has("x-mcp-toolsets")).toBe(false);
  expect(headers.has("x-mcp-readonly")).toBe(false);
});
