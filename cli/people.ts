// The plain functions behind pnpm users, so tests can call them.

import { z } from "zod";

import {
  connectToken,
  disconnectToken,
  GitHubToken,
  resealTokens,
} from "../src/lib/github-tokens.ts";
import {
  AccessLevel,
  addPerson,
  changeLevel,
  Email,
  listPeople,
  NewPerson,
  removePerson,
} from "../src/lib/people.ts";
import {
  addService,
  changeServiceLevel,
  defaultKeyDays,
  issueKey,
  KeyDays,
  listServices,
  NewService,
  removeService,
  revokeKey,
  ServiceName,
  terminal,
} from "../src/lib/services.ts";

export const usersUsage = `Usage:
  pnpm users                                  list who can sign in, and the services
  pnpm users add <email> <level> "<name>"     add someone
  pnpm users service "<name>" <level> [days]  add a service, and show its first key
  pnpm users key "<name>" [days]              give a service one more key
  pnpm users revoke "<name>" <last 4>         end one of a service's keys
  pnpm users level <email or name> <level>    change a level
  pnpm users remove <email or name>           remove someone, or a service and its keys
  pnpm users connect <email>                  save an admin's GitHub token, which it asks for
  pnpm users disconnect <email>               delete someone's GitHub token
  pnpm users reseal                           seal the saved tokens with the key now in SECRETS_KEY
Levels: viewer, agent, admin. Days: 1 to 365, or never. Without them, a key lasts ${defaultKeyDays}.`;

/** What was typed, by the schema, or an error that says what's wrong with it. */
function read<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map(({ message }) => message).join(" "));
}

const showKey = (name: string, key: string) =>
  `The key for ${name}, shown this once:\n${key}`;

const dayOf = (date: Date) => date.toISOString().slice(0, 10);

async function list(): Promise<string> {
  const people = await listPeople();
  const lines = people.map(
    (one) => `${one.level.padEnd(6)}  ${one.email}  ${one.name}`,
  );
  if (people.length === 0) lines.push("Nobody can sign in yet.");
  for (const { name, level, keys } of await listServices()) {
    lines.push(`${level.padEnd(6)}  ${name} (service)`);
    for (const key of keys) {
      const state = key.revokedAt
        ? `revoked ${dayOf(key.revokedAt)}`
        : !key.expiresAt
          ? "never expires"
          : `${key.expired ? "expired" : "expires"} ${dayOf(key.expiresAt)}`;
      const used = key.lastUsedAt
        ? `used ${dayOf(key.lastUsedAt)}`
        : "never used";
      lines.push(
        `        …${key.last4}  ${state}, ${used}, by ${key.issuedBy}`,
      );
    }
  }
  if (people.length === 0) lines.push(usersUsage);
  return lines.join("\n");
}

/** Revokes the one working key of a service that ends in these characters. */
async function revoke(name: string, last4: string): Promise<string> {
  const service = (await listServices()).find(
    (one) => one.name.toLowerCase() === name.toLowerCase(),
  );
  const [key, another] =
    service?.keys.filter((one) => one.last4 === last4 && !one.revokedAt) ?? [];
  if (!key) throw new Error(`${name} has no working key ending in ${last4}.`);
  if (another) {
    throw new Error(
      `${name} has 2 keys ending in ${last4}. Revoke it at /admin/users.`,
    );
  }
  await revokeKey(key.id);
  return `Revoked the key ending in ${last4}.`;
}

/**
 * Runs one command and gives the line, or the list, to print. `askHidden` asks
 * a person for a secret without showing what they type.
 */
export async function runUsers(
  args: readonly string[],
  askHidden: (question: string) => Promise<string>,
): Promise<string> {
  const [command, who, ...rest] = args;
  if (command === undefined) return list();
  const [first, second] = rest;
  // A service's name never has an @.
  const service = who !== undefined && !who.includes("@");
  if (command === "add" && args.length === 4) {
    const person = read(NewPerson, { email: who, level: first, name: second });
    await addPerson(person);
    return `Added ${person.email} as ${person.level}.`;
  }
  if (command === "service" && (args.length === 3 || args.length === 4)) {
    const added = read(NewService, { name: who, level: first });
    const days = read(KeyDays, second ?? defaultKeyDays);
    const key = await addService(added, days, terminal);
    return `Added ${added.name} as ${added.level}.\n${showKey(added.name, key)}`;
  }
  if (command === "key" && (args.length === 2 || args.length === 3)) {
    const name = read(ServiceName, who);
    const days = read(KeyDays, first ?? defaultKeyDays);
    return showKey(name, await issueKey(name, days, terminal));
  }
  if (command === "revoke" && args.length === 3) {
    return revoke(read(ServiceName, who), first);
  }
  if (command === "level" && args.length === 3) {
    const level = read(AccessLevel, first);
    const changed = read(service ? ServiceName : Email, who);
    await (service ? changeServiceLevel : changeLevel)(changed, level);
    return `${changed} is now ${level}.`;
  }
  if (command === "remove" && args.length === 2) {
    const removed = read(service ? ServiceName : Email, who);
    await (service ? removeService : removePerson)(removed);
    return `Removed ${removed}.`;
  }
  if (command === "connect" && args.length === 2) {
    const email = read(Email, who);
    const token = await askHidden(`GitHub token of ${email}: `);
    await connectToken(email, read(GitHubToken, token));
    return `Connected the GitHub token of ${email}.`;
  }
  if (command === "disconnect" && args.length === 2) {
    const email = read(Email, who);
    return (await disconnectToken(email))
      ? `Deleted the GitHub token of ${email}.`
      : `${email} has no GitHub token connected.`;
  }
  if (command === "reseal" && args.length === 1) {
    const { resealed, stuck } = await resealTokens();
    const done = `Resealed ${resealed} ${resealed === 1 ? "token" : "tokens"}.`;
    if (stuck.length === 0) return done;
    // Fails, so nobody drops the old key while a token still needs it.
    throw new Error(
      `${done} No key here opens the tokens of ${stuck.join(", ")}: add the key that sealed them to SECRETS_KEYS_PREVIOUS, or connect them again.`,
    );
  }
  throw new Error(usersUsage);
}
