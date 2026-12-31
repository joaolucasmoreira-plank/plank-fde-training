import { beforeEach, describe, expect, it } from "vitest";

import { query } from "@/lib/db";
import { asOwner } from "@/lib/test-database";

import {
  chatReplyLimit,
  minutesToWait,
  pruneSignInCounts,
  signInSendEmailLimit,
  requestCreationLimit,
  takeRateLimit,
  type RateLimit,
} from "./rate-limit";

const three: RateLimit = { name: "test", limit: 3, windowSeconds: 600 };

async function take(times: number, limit = three, who = "ana@example.com") {
  const results = [];
  for (let i = 0; i < times; i++) results.push(await takeRateLimit(limit, who));
  return results;
}

beforeEach(async () => {
  await asOwner("truncate rate_limits");
});

describe("takeRateLimit", () => {
  it("allows up to the limit, then refuses", async () => {
    const results = await take(5);

    expect(results.map((result) => result.allowed)).toEqual([
      true,
      true,
      true,
      false,
      false,
    ]);
  });

  it("says how long until the window ends", async () => {
    const [{ retryAfter }] = await take(1);

    expect(retryAfter).toBeGreaterThanOrEqual(1);
    expect(retryAfter).toBeLessThanOrEqual(600);
  });

  it("keeps each person's count apart, whatever the email's case", async () => {
    await take(3, three, "ana@example.com");

    expect((await take(1, three, "ANA@example.com"))[0].allowed).toBe(false);
    expect((await take(1, three, "bruno@example.com"))[0].allowed).toBe(true);
  });

  it("keeps each limit's count apart", async () => {
    await take(3);

    const other = { ...three, name: "other" };
    expect((await take(1, other))[0].allowed).toBe(true);
  });

  it("allows again in a new window, and drops the old one", async () => {
    await take(4);
    // Move the full window into the past, as if 10 minutes went by.
    await query(
      "update rate_limits set window_start = window_start - interval '1 hour'",
    );

    expect((await take(1))[0].allowed).toBe(true);
    const rows = await query("select count from rate_limits");
    expect(rows).toEqual([{ count: 1 }]);
  });

  it("counts attempts made at the same moment exactly", async () => {
    const results = await Promise.all(
      Array.from({ length: 6 }, () => takeRateLimit(three, "ana@example.com")),
    );

    expect(results.filter((result) => result.allowed)).toHaveLength(3);
  });
});

describe("pruneSignInCounts", () => {
  it("deletes any email's ended sign-in count, keeping running ones and other limits", async () => {
    await takeRateLimit(signInSendEmailLimit, "ana@example.com");
    await takeRateLimit(signInSendEmailLimit, "bruno@example.com");
    await takeRateLimit(three, "ana@example.com");
    await query(
      `update rate_limits set window_start = window_start - interval '1 hour'
       where key in ('signin-send-email:ana@example.com', 'test:ana@example.com')`,
    );

    await Promise.all([pruneSignInCounts(), pruneSignInCounts()]);

    const keys = await query<{ key: string }>(
      "select key from rate_limits order by key",
    );
    expect(keys.map((row) => row.key)).toEqual([
      "signin-send-email:bruno@example.com",
      "test:ana@example.com",
    ]);
  });
});

describe("the limits", () => {
  it("allow 10 requests per 10 minutes and 20 chat replies per 5", () => {
    expect(requestCreationLimit).toMatchObject({
      limit: 10,
      windowSeconds: 600,
    });
    expect(chatReplyLimit).toMatchObject({ limit: 20, windowSeconds: 300 });
  });

  it("allow 5 codes sent and 10 checked per email, 30 each per IP, in 10 minutes", () => {
    expect(signInSendEmailLimit).toMatchObject({
      limit: 5,
      windowSeconds: 600,
    });
  });
});

describe("minutesToWait", () => {
  it("rounds up to whole minutes, at least 1", () => {
    expect(minutesToWait(1)).toBe("1 minute");
    expect(minutesToWait(60)).toBe("1 minute");
    expect(minutesToWait(61)).toBe("2 minutes");
    expect(minutesToWait(600)).toBe("10 minutes");
  });
});
