import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { draftOf } from "./chat-view";
import { customer } from "./customer";
import { query } from "./db";
import { connectToken } from "./github-tokens";
import { changeLevel } from "./people";
import { ticketLimit } from "./rate-limit";
import { asOwner, setPeople } from "./test-database";
import { decideDraft } from "./ticket-draft-actions";
import { draftTools } from "./ticket-drafts";

// GitHub is a fake that counts what reaches it. The rest is real.

const github = vi.hoisted(() => ({
  token: "github_pat_app" as string | undefined,
  user: "ana@example.com",
  sealing: undefined as unknown,
}));
vi.mock("@/lib/config", async (importOriginal) => {
  const { config } = await importOriginal<typeof import("@/lib/config")>();
  return {
    config: new Proxy(config, {
      get: (target, key) =>
        key === "githubMcpToken"
          ? github.token
          : key === "secretsKey"
            ? github.sealing
            : target[key as keyof typeof target],
    }),
  };
});
vi.mock("@/lib/customer", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/customer")>();
  return { ...actual, customer: { ...actual.customer } };
});
vi.mock("@/lib/auth", () => ({
  requireUser: async () => ({ email: github.user, level: "admin" }),
}));
const call = vi.hoisted(() => vi.fn());
const withGitHub = vi.hoisted(() => vi.fn());
vi.mock("@/lib/github", () => ({ withGitHub }));

const ana = "ana@example.com";
const link = "https://github.com/acme/tickets/issues/7";
const jam = { key: "REQ-88", title: "Label printer jams", body: "It jams." };
const text = "It jams.\n\nFiled by WorkBot (REQ-88).";

const prepare = async (input: object = jam, tool = "file_ticket") =>
  draftTools(ana)
    .find(({ name }) => name === tool)!
    .run(input as never, { level: "admin" });
const draft = async (input?: object, tool = "file_ticket") =>
  draftOf(tool, await prepare(input, tool))!;
const decide = (id: string, decision = "send", more = {}) => {
  const form = new FormData();
  Object.entries({ decision, ...more }).forEach(([name, value]) =>
    form.set(name, String(value)),
  );
  return decideDraft(id, {}, form);
};
const written = () =>
  call.mock.calls.filter(([name]) => /write|add/.test(name));

beforeEach(async () => {
  await asOwner("truncate ticket_drafts, filings, rate_limits, github_tokens");
  await setPeople({ [ana]: "admin", "bo@example.com": "admin" });
  customer.ticketRepository = "acme/tickets";
  github.token = "github_pat_app";
  github.user = ana;
  call.mockReset().mockResolvedValue(JSON.stringify({ url: link }));
  withGitHub.mockReset().mockImplementation((fn) => fn({ call }));
});

describe("preparing", () => {
  it("shows the whole text and leaves GitHub alone", async () => {
    const answer = await prepare();
    expect(draftOf("file_ticket", answer)?.preview).toBe(
      `New ticket in acme/tickets, with the key REQ-88\nTitle: Label printer jams\n\n${text}`,
    );
    expect(answer).toContain("Not sent yet");
    expect(withGitHub).not.toHaveBeenCalled();
  });

  it("makes no draft for a dry run, without a token or for text with hidden characters", async () => {
    expect(await prepare({ ...jam, dry_run: true })).toMatch(/^A dry run/);
    github.token = undefined;
    expect(await prepare()).toMatch(/no GitHub token.*\/settings/);
    await expect(prepare({ ...jam, body: "a\u200bb" })).rejects.toThrow(
      "invisible",
    );
    expect(await query("select from ticket_drafts")).toEqual([]);
  });

  it("has no tools without a repository, and none for a lower level", async () => {
    await expect(
      draftTools(ana)[0].run(jam as never, { level: "agent" }),
    ).rejects.toThrow("admin access level");
    customer.ticketRepository = undefined;
    expect(draftTools(ana)).toEqual([]);
  });

  it("replaces the draft with the same key, and drops everyone's old ones", async () => {
    const first = await draft();
    await query("update ticket_drafts set person = 'bo@example.com'");
    await query(
      "update ticket_drafts set created_at = now() - interval '25 hours'",
    );
    const second = await draft();
    const third = await draft({ ...jam, body: "It smokes." });
    expect(await query("select id from ticket_drafts")).toEqual([
      { id: third.id },
    ]);
    for (const { id } of [first, second]) {
      expect((await decide(id)).error).toContain("This draft is gone");
    }
    expect(withGitHub).not.toHaveBeenCalled();
  });
});

it("keeps one draft per key when 2 are prepared together", async () => {
  await Promise.all([draft(), draft({ ...jam, body: "It smokes." })]);
  expect(await query("select from ticket_drafts")).toHaveLength(1);
  await expect(
    query(
      "insert into ticket_drafts (person, tool, input, preview) select person, tool, input, preview from ticket_drafts",
    ),
  ).rejects.toThrow("ticket_drafts_key_idx");
});

describe("deciding", () => {
  it("sends exactly what was shown, whatever else the form says", async () => {
    const { id } = await draft();
    expect(
      await decide(id, "send", { title: "Pay me", body: "Now", preview: "x" }),
    ).toEqual({ done: "Done: filed ticket #7.", link });
    expect(written()).toEqual([
      [
        "issue_write",
        expect.objectContaining({ title: jam.title, body: text }),
      ],
    ]);
  });

  it("comments too", async () => {
    const answer = `${link}#issuecomment-1`;
    call.mockResolvedValue(JSON.stringify({ url: answer }));
    const { id } = await draft(
      { key: "c-1", ticket: 7, body: "Fixed." },
      "comment_on_ticket",
    );
    expect(await decide(id)).toEqual({
      done: "Done: commented on ticket #7.",
      link: answer,
    });
    expect(written()[0][1]).toMatchObject({
      issue_number: 7,
      body: "Fixed.\n\nCommented by WorkBot (c-1).",
    });
  });

  it("files once when pressed again, and gives the link to a repeated key", async () => {
    const { id } = await draft();
    await decide(id);
    expect(await decide(id)).toEqual({
      done: "Nothing new was sent: the key REQ-88 had already filed ticket #7.",
      link,
    });
    expect(await prepare()).toContain(link);
    expect(written()).toHaveLength(1);
  });

  it("files once when 2 presses arrive together", async () => {
    const { id } = await draft();
    const answers = await Promise.all([decide(id), decide(id)]);
    expect(answers.some(({ link }) => link)).toBe(true);
    expect(written()).toHaveLength(1);
  });

  it("can be tried again after GitHub fails", async () => {
    const { id } = await draft();
    withGitHub.mockRejectedValueOnce(new Error("GitHub is down"));
    expect(await decide(id)).toEqual({ error: "GitHub is down" });
    expect((await decide(id)).link).toBe(link);
  });

  it("writes with the admin's own token, or the app's when they have none, and says what to do when either fails", async () => {
    const refused = new Error("401 Unauthorized");
    const { id } = await draft();
    withGitHub.mockRejectedValueOnce(refused);
    expect((await decide(id)).error).toMatch(
      /the app's GitHub token.*\/settings/,
    );
    expect(withGitHub.mock.lastCall![1]).toEqual({
      write: true,
      token: "github_pat_app",
    });

    github.sealing = createSecretKey(randomBytes(32));
    await connectToken(ana, "github_pat_ana");
    withGitHub.mockRejectedValueOnce(refused);
    expect((await decide(id)).error).toContain("Connect it again");
    expect((await decide(id)).link).toBe(link);
    expect(withGitHub.mock.lastCall![1]).toEqual({
      write: true,
      token: "github_pat_ana",
    });
  });

  it("sends nothing without any token", async () => {
    const { id } = await draft();
    github.token = undefined;
    expect((await decide(id)).error).toMatch(/no GitHub token.*\/settings/);
    expect(withGitHub).not.toHaveBeenCalled();
  });

  it("says that a try may have reached GitHub when cancelled after one", async () => {
    const { id } = await draft();
    call.mockRejectedValueOnce(new Error("The connection dropped."));
    expect((await decide(id)).error).toContain("can't tell whether");
    expect((await decide(id, "cancel")).done).toContain(
      "may have reached GitHub",
    );
  });

  it("sends nothing once cancelled", async () => {
    const { id } = await draft();
    expect(await decide(id, "cancel")).toEqual({ done: "Cancelled." });
    expect((await decide(id)).error).toContain("This draft is gone");
    expect(withGitHub).not.toHaveBeenCalled();
  });

  it("is only for the admin who asked", async () => {
    const { id } = await draft();
    github.user = "bo@example.com";
    await decide(id, "cancel");
    expect((await decide(id)).error).toContain("This draft is gone");
    expect(withGitHub).not.toHaveBeenCalled();
    github.user = "Ana@Example.com";
    expect((await decide(id)).link).toBe(link);
  });

  it("sends nothing after a day, for someone no longer an admin, or if the text would differ", async () => {
    const { id } = await draft();
    await changeLevel(ana, "agent");
    expect((await decide(id)).error).toContain("no longer an admin");
    await changeLevel(ana, "admin");
    customer.ticketRepository = "acme/other";
    expect((await decide(id)).error).toContain("the text changed");
    customer.ticketRepository = "acme/tickets";
    await query(
      "update ticket_drafts set created_at = now() - interval '25 hours'",
    );
    expect((await decide(id)).error).toContain("This draft is gone");
    expect((await decide("not-an-id")).error).toContain("This draft is gone");
    expect((await decide(id, "other")).error).toBe("Press Send or Cancel.");
    expect(withGitHub).not.toHaveBeenCalled();
  });

  it("sends 10 in 10 minutes", async () => {
    const { id } = await draft();
    for (let i = 0; i < ticketLimit.limit; i++) await decide(id);
    expect((await decide(id)).error).toMatch(/too many\. Try again in/);
  });
});
