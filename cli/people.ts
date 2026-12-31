// The plain functions behind pnpm users, so tests can call them.

import { z } from "zod";

import {
  AccessLevel,
  addPerson,
  changeLevel,
  Email,
  listPeople,
  NewPerson,
  removePerson,
} from "../src/lib/people.ts";

export const usersUsage = `Usage:
  pnpm users                                 list who can sign in
  pnpm users add <email> <level> "<name>"    add someone
  pnpm users level <email> <level>           change someone's level
  pnpm users remove <email>                  remove someone
Levels: viewer, agent, admin.`;

/** What was typed, by the schema, or an error that says what's wrong with it. */
function read<T>(schema: z.ZodType<T>, input: unknown): T {
  const parsed = schema.safeParse(input);
  if (parsed.success) return parsed.data;
  throw new Error(parsed.error.issues.map(({ message }) => message).join(" "));
}

/** Runs one command and gives the line, or the list, to print. */
export async function runUsers(args: readonly string[]): Promise<string> {
  const [command, email, level, name] = args;
  if (command === undefined) {
    const people = await listPeople();
    if (people.length === 0) return `Nobody can sign in yet.\n${usersUsage}`;
    return people
      .map((one) => `${one.level.padEnd(6)}  ${one.email}  ${one.name}`)
      .join("\n");
  }
  if (command === "add" && args.length === 4) {
    const person = read(NewPerson, { email, level, name });
    await addPerson(person);
    return `Added ${person.email} as ${person.level}.`;
  }
  if (command === "level" && args.length === 3) {
    const change = read(z.object({ email: Email, level: AccessLevel }), {
      email,
      level,
    });
    await changeLevel(change.email, change.level);
    return `${change.email} is now ${change.level}.`;
  }
  if (command === "remove" && args.length === 2) {
    const removed = read(Email, email);
    await removePerson(removed);
    return `Removed ${removed}.`;
  }
  throw new Error(usersUsage);
}
