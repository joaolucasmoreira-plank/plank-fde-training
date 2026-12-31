import "server-only";

import {
  createCipheriv,
  createDecipheriv,
  createHash,
  type KeyObject,
  randomBytes,
} from "node:crypto";

import { config } from "./config.ts";

// Seals a secret before it's saved, with AES-256-GCM and a key that is never
// in the database: SECRETS_KEY seals, and it or one of SECRETS_KEYS_PREVIOUS
// opens. The terminal runs this file in Node, so it imports by relative path.

/** A sealed secret, and the fingerprint of the key that opens it. */
export type Sealed = { sealed: string; keyId: string };

const ivBytes = 12;
const tagBytes = 16;

/** Tells keys apart. The key is random, so its hash gives nothing away. */
const idOf = (key: KeyObject) =>
  createHash("sha256").update(key.export()).digest("hex").slice(0, 16);

/** The fingerprint of the key that seals now, or undefined without one. */
export const sealingKeyId = () => config.secretsKey && idOf(config.secretsKey);

/** What a secret is bound to, so a copy of it opens nowhere else. */
const bindingOf = (owner: string) =>
  Buffer.from(JSON.stringify([config.customer, owner]));

/** Seals a secret for one owner of this customer. Throws without SECRETS_KEY. */
export function seal(secret: string, owner: string): Sealed {
  const key = config.secretsKey;
  if (!key) throw new Error("SECRETS_KEY isn't set.");
  const iv = randomBytes(ivBytes);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(bindingOf(owner));
  const text = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return {
    sealed: Buffer.concat([iv, cipher.getAuthTag(), text]).toString("base64"),
    keyId: idOf(key),
  };
}

/**
 * Opens what `seal` made for the same owner. Null when its key isn't set
 * here, or when it was changed or copied from another owner or customer.
 */
export function unseal(
  { sealed, keyId }: Sealed,
  owner: string,
): string | null {
  const key = [config.secretsKey, ...config.previousSecretsKeys].find(
    (one) => one && idOf(one) === keyId,
  );
  if (!key) return null;
  const bytes = Buffer.from(sealed, "base64");
  const textAt = ivBytes + tagBytes;
  try {
    const decipher = createDecipheriv(
      "aes-256-gcm",
      key,
      bytes.subarray(0, ivBytes),
      { authTagLength: tagBytes },
    );
    decipher.setAAD(bindingOf(owner));
    decipher.setAuthTag(bytes.subarray(ivBytes, textAt));
    return Buffer.concat([
      decipher.update(bytes.subarray(textAt)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
