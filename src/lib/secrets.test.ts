import { createSecretKey, randomBytes } from "node:crypto";

import { beforeEach, expect, it, vi } from "vitest";

import { seal, unseal } from "./secrets";

const config = vi.hoisted(() => ({
  customer: "acme",
  secretsKey: undefined as unknown,
  previousSecretsKeys: [] as unknown[],
}));
vi.mock("@/lib/config", () => ({ config }));

const newKey = () => createSecretKey(randomBytes(32));

beforeEach(() => {
  config.customer = "acme";
  config.secretsKey = newKey();
  config.previousSecretsKeys = [];
});

it("opens for its owner, and never holds or repeats the secret", () => {
  const one = seal("github_pat_secret", "ana");
  expect(unseal(one, "ana")).toBe("github_pat_secret");
  const bytes = Buffer.from(one.sealed, "base64").toString("latin1");
  expect(bytes).not.toContain("secret");
  expect(seal("github_pat_secret", "ana").sealed).not.toBe(one.sealed);
});

it("doesn't open for another owner or customer", () => {
  const one = seal("github_pat_secret", "ana");
  expect(unseal(one, "bo")).toBeNull();
  config.customer = "other";
  expect(unseal(one, "ana")).toBeNull();
});

it("doesn't open once any part of it is changed or cut", () => {
  const one = seal("github_pat_secret", "ana");
  const bytes = Buffer.from(one.sealed, "base64");
  for (let at = 0; at < bytes.length; at++) {
    const changed = Buffer.from(bytes);
    changed[at] ^= 1;
    const sealed = changed.toString("base64");
    expect(unseal({ ...one, sealed }, "ana")).toBeNull();
  }
  for (const length of [0, 12, 20, 28]) {
    const sealed = bytes.subarray(0, length).toString("base64");
    expect(unseal({ ...one, sealed }, "ana")).toBeNull();
  }
});

it("opens with an earlier key until that's gone, and seals with the new one", () => {
  const old = config.secretsKey;
  const one = seal("github_pat_secret", "ana");
  config.secretsKey = newKey();
  config.previousSecretsKeys = [old];
  expect(unseal(one, "ana")).toBe("github_pat_secret");
  const again = seal("github_pat_secret", "ana");
  config.previousSecretsKeys = [];
  expect(unseal(one, "ana")).toBeNull();
  expect(unseal(again, "ana")).toBe("github_pat_secret");
});

it("seals nothing without a key", () => {
  config.secretsKey = undefined;
  expect(() => seal("github_pat_secret", "ana")).toThrow("SECRETS_KEY");
});
