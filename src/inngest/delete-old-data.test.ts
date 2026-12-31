import { InngestTestEngine } from "@inngest/test";
import { beforeEach, expect, it, vi } from "vitest";

import * as db from "@/lib/db";
import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";

import { deleteOldData } from "./delete-old-data";

beforeEach(async () => {
  await asOwner(
    "truncate traces, ticket_log, page_reads, rate_limits, ticket_drafts, inbox",
  );
  await query(
    `insert into traces (person, name, prompt, model, ok, created_at)
     select 'ana@example.com', 'chat', 'p@1', 'm', true, now() - interval '91 days'
     from generate_series(1, 2)`,
  );
  await query(
    `insert into page_reads (outcome, created_at)
     values ('miss', now() - interval '31 days')`,
  );
});

type Options = ConstructorParameters<typeof InngestTestEngine>[0];
const run = (options?: Partial<Options>) =>
  new InngestTestEngine({
    function: deleteOldData,
    events: [{ name: "inngest/scheduled.timer", data: {} }],
    ...options,
  }).execute();

const nothing = {
  traces: 0,
  ticketLog: 0,
  pageReads: 0,
  uploads: 0,
  usageCounts: 0,
  ticketDrafts: 0,
};

it("runs every night", () => {
  expect(deleteOldData.opts.triggers).toMatchObject([{ cron: "0 4 * * *" }]);
});

it("answers how many of each kind it deleted, and none the second time", async () => {
  expect((await run()).result).toEqual({ ...nothing, traces: 2, pageReads: 1 });
  expect((await run()).result).toEqual(nothing);
});

it("deletes the other kinds when one fails, and says which", async () => {
  const real = db.query;
  vi.spyOn(db, "query").mockImplementation((text, params) =>
    text.includes("from traces")
      ? Promise.reject(new Error("lock timeout"))
      : real(text, params),
  );
  // The test engine stops at a step's first failure. Inngest goes on once its
  // retries are used up, and the step then rejects, as it does here.
  const { error } = await run({
    transformCtx: (ctx) => ({
      ...ctx,
      step: { ...ctx.step, run: (_: string, work: () => unknown) => work() },
    }),
  } as Partial<Options>);
  vi.restoreAllMocks();

  expect(error).toMatchObject({
    message: expect.stringMatching(
      /^Couldn't delete the old traces\. Deleted: .*"pageReads":1/,
    ),
  });
  expect(await query("select 1 from page_reads")).toEqual([]);
  expect(await query("select 1 from traces")).toHaveLength(2);
});
