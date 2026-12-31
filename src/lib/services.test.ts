import { createHash } from "node:crypto";

import { beforeEach, describe, expect, it } from "vitest";

import { query } from "./db";
import {
  addService,
  changeServiceLevel,
  issueKey,
  KeyDays,
  listServices,
  removeService,
  revokeKey,
  ServiceName,
  serviceOf,
} from "./services";
import { changeLevel, removePerson } from "./people";
import { asOwner, setPeople } from "./test-database";

beforeEach(async () => {
  await asOwner("truncate services cascade");
  await setPeople({ [ana]: "admin", [bo]: "admin" });
});

const intake = { name: "Intake service", level: "agent" } as const;
const ana = "ana@example.com";
const bo = "bo@example.com";
const keysOf = async () => (await listServices())[0].keys;

describe("a service's keys", () => {
  it("work, and are kept only as a hash", async () => {
    const key = await addService(intake, 7, ana);

    expect(key).toMatch(/^wb_[\w-]{43}$/);
    expect(await serviceOf(key)).toEqual(intake);
    expect(await serviceOf(`${key}x`)).toBe("unknown");
    expect(await serviceOf("")).toBe("unknown");
    const saved = JSON.stringify([
      await query("select * from service_keys"),
      await query("select * from services"),
    ]);
    expect(saved).not.toContain(key.slice(3, -4));
    expect(await query("select hash from service_keys")).toEqual([
      { hash: createHash("sha256").update(key).digest("hex") },
    ]);
    expect(await keysOf()).toMatchObject([
      { last4: key.slice(-4), issuedBy: ana, revokedAt: null, expired: false },
    ]);
  });

  it("work side by side, and revoking one leaves the other", async () => {
    const first = await addService(intake, 7, ana);
    const second = await issueKey("INTAKE service", null, "terminal");
    const old = (await keysOf()).find((k) => k.last4 === first.slice(-4))!;

    await revokeKey(old.id);

    expect(await serviceOf(first)).toBe("unknown");
    expect(await serviceOf(second)).toEqual(intake);
    expect((await keysOf()).map((k) => k.revokedAt !== null).sort()).toEqual([
      false,
      true,
    ]);
  });

  it.each([
    [7, 7],
    [30, 30],
    [365, 365],
    [null, null],
  ])("last %s days", async (days, expected) => {
    await addService(intake, days, ana);
    const [row] = await query(
      "select extract(day from expires_at - issued_at)::integer as days from service_keys",
    );
    expect(row.days).toBe(expected);
  });

  it("stop working once they expire", async () => {
    const key = await addService(intake, 7, ana);
    await query("update service_keys set expires_at = now()");

    expect(await serviceOf(key)).toBe("expired");
    expect(await keysOf()).toMatchObject([{ expired: true, lastUsedAt: null }]);
  });

  it("note when they were used, at most once a minute", async () => {
    const key = await addService(intake, 7, ana);
    expect((await keysOf())[0].lastUsedAt).toBeNull();
    await serviceOf(key);
    const [{ lastUsedAt }] = await keysOf();
    expect(lastUsedAt).toBeInstanceOf(Date);
    await serviceOf(key);
    expect((await keysOf())[0].lastUsedAt).toEqual(lastUsedAt);

    await query(
      "update service_keys set last_used_at = now() - interval '2 minutes'",
    );
    await serviceOf(key);
    expect((await keysOf())[0].lastUsedAt!.getTime()).toBeGreaterThanOrEqual(
      lastUsedAt!.getTime(),
    );
  });
});

describe("the keys an admin issued", () => {
  it.each([
    ["is removed", () => removePerson(ana)],
    ["gets a lower level", () => changeLevel(ana, "agent")],
  ])("end when the admin %s, and no others", async (_, change) => {
    const hers = await addService(intake, null, ana);
    const his = await issueKey(intake.name, 7, bo);
    const typed = await issueKey(intake.name, 7, "terminal");
    await changeLevel(ana, "admin"); // Changes nothing.
    expect(await serviceOf(hers)).toEqual(intake);

    await change();

    expect(await serviceOf(hers)).toBe("unknown");
    expect(await serviceOf(his)).toEqual(intake);
    expect(await serviceOf(typed)).toEqual(intake);
    // They can't issue another, nor does coming back bring the old one back.
    await expect(issueKey(intake.name, 7, ana)).rejects.toThrow();
    await setPeople({ [ana]: "admin" });
    expect(await serviceOf(hers)).toBe("unknown");
  });
});

describe("a service", () => {
  it("changes level at once, and its keys go with it", async () => {
    const key = await addService(intake, 7, ana);
    await changeServiceLevel("intake service", "viewer");
    expect(await serviceOf(key)).toMatchObject({ level: "viewer" });

    await removeService(intake.name);
    expect(await serviceOf(key)).toBe("unknown");
    expect(await query("select * from service_keys")).toEqual([]);
  });

  it("has a name of its own, whatever its capitals", async () => {
    await addService(intake, 7, ana);
    await expect(
      addService({ ...intake, name: "INTAKE SERVICE" }, 7, ana),
    ).rejects.toThrow("There is already a service called INTAKE SERVICE.");
    expect(await keysOf()).toHaveLength(1);
    for (const change of [
      issueKey("Other", 7, ana),
      changeServiceLevel("Other", "admin"),
      removeService("Other"),
    ]) {
      await expect(change).rejects.toThrow("There is no service called Other.");
    }
  });
});

it.each(["", " ", "ana@example.com", "a\nb", "x".repeat(61)])(
  "refuses the name %j",
  (name) => expect(ServiceName.safeParse(name).success).toBe(false),
);

it("takes from 1 to 365 days, or never", () => {
  expect(["1", "30", "365", "never"].map((d) => KeyDays.parse(d))).toEqual([
    1,
    30,
    365,
    null,
  ]);
  for (const days of ["", "0", "366", "-1", "1.5", "7 days", "Never"]) {
    expect(KeyDays.safeParse(days).success).toBe(false);
  }
});
