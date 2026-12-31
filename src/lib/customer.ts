import "server-only";

// The customer this build serves: its file in content/customers, which
// CUSTOMER names, checked. A wrong file throws as this module loads, which
// fails the build and every program that reads it. The browser never gets it:
// a Client Component takes the names and teams it shows as props.

import { readFileSync } from "node:fs";
import path from "node:path";

import { z } from "zod";

import { checkFile } from "./check-file.ts";
import { config } from "./config.ts";
import { sections } from "./knowledge-layout.ts";
import { defaults, Overrides, resolve } from "./settings.ts";

const text = z.string().trim().min(1);

const customerSchema = z
  .strictObject({
    company: z.strictObject({
      name: text,
      /** What the company is, to follow its name: "a supplier that ...". */
      description: text,
    }),
    /** What the assistant calls itself. */
    assistant: text,
    teams: z
      .array(
        z.strictObject({
          // Letters only: the database's check on a request's team is built
          // from these (src/lib/schema.ts).
          id: z.string().regex(/^[a-z]+$/, "Use lowercase letters a to z only"),
          label: text,
          /** What gets filed to the team, to follow "<id> for". */
          files: text,
          /** Whether the chat sends employees to this team. */
          helpsEmployees: z.boolean(),
        }),
      )
      .refine((teams) => teams.some((team) => team.helpsEmployees), {
        error: "At least one team must help employees",
      }),
    /** What an admin can be made responsible for, at /admin/settings. */
    roles: z.array(
      z.strictObject({
        id: z
          .string()
          .regex(/^[a-z]+(-[a-z]+)*$/, "Use words like finance-lead"),
        /** To follow "the": "finance lead". */
        name: text,
      }),
    ),
    /** Gets what fits no other team. */
    defaultTeam: z.string(),
    /** Hears when model calls fail or cost too much. */
    alertTeam: z.string(),
    /** The chat prompt's example of a matter that goes to one team, which helps employees. */
    exampleMatter: z.strictObject({ matter: text, team: z.string() }),
    /** The team that gets each kind of document. */
    filing: z.strictObject({
      invoice: z.string(),
      complaintEmail: z.string(),
      questionEmail: z.string(),
      otherEmail: z.string(),
      letter: z.string(),
      job: z.string(),
    }),
    /** The knowledge base's sections a tool may read for a caller with no level. From viewer up, it's all of them. */
    publicSections: z
      .array(
        z.enum(sections, {
          error: ({ input }) => `There is no section "${input}"`,
        }),
      )
      .min(1),
    /** The GitHub repository whose issues are the customer's tickets. Without it, there's no ticketing system. */
    ticketRepository: z
      .string()
      .regex(/^[\w.-]+\/[\w.-]+$/, "Use <owner>/<repository>")
      .optional(),
    /** What this customer changes in content/defaults.json. */
    settings: Overrides.default({}),
  })
  .superRefine((customer, context) => {
    const ids = customer.teams.map(({ id }) => id);
    ids.forEach((id, index) => {
      if (ids.indexOf(id) !== index) {
        context.addIssue({
          code: "custom",
          path: ["teams", index, "id"],
          message: `The team "${id}" is named twice`,
        });
      }
    });
    const roles = customer.roles.map(({ id }) => id);
    roles.forEach((id, index) => {
      if (roles.indexOf(id) !== index) {
        context.addIssue({
          code: "custom",
          path: ["roles", index, "id"],
          message: `The role "${id}" is named twice`,
        });
      }
    });
    const rules: [path: string[], team: string][] = [
      [["defaultTeam"], customer.defaultTeam],
      [["alertTeam"], customer.alertTeam],
      [["exampleMatter", "team"], customer.exampleMatter.team],
      ...Object.entries(customer.filing).map(
        ([kind, team]): [string[], string] => [["filing", kind], team],
      ),
    ];
    for (const [path, team] of rules) {
      if (!ids.includes(team)) {
        context.addIssue({
          code: "custom",
          path,
          message: `There is no team "${team}"`,
        });
      }
    }
    const { team } = customer.exampleMatter;
    if (customer.teams.some((one) => one.id === team && !one.helpsEmployees)) {
      context.addIssue({
        code: "custom",
        path: ["exampleMatter", "team"],
        message: `The team "${team}" doesn't help employees`,
      });
    }
  });
export type Customer = z.infer<typeof customerSchema>;

/** The text of one of the customer's 2 files, by its name in content/customers. */
export function readCustomerFile(name: string): string {
  const file = path.join(process.cwd(), "content", "customers", name);
  try {
    return readFileSync(file, "utf8");
  } catch (cause) {
    throw new Error(
      `CUSTOMER is "${config.customer}", and content/customers/${name} can't be read.`,
      { cause },
    );
  }
}

function parseJson(text: string, file: string): unknown {
  try {
    return JSON.parse(text);
  } catch (cause) {
    throw new Error(`${file} isn't JSON.`, { cause });
  }
}

/** A file's contents as a customer. Throws with every problem and where it is. */
export const parseCustomer = (contents: unknown, file: string): Customer =>
  checkFile(customerSchema, contents, file);

const name = `${config.customer}.json`;
const file = `content/customers/${name}`;
export const customer = parseCustomer(
  parseJson(readCustomerFile(name), file),
  file,
);

/** The settings this deployment runs on: src/lib/settings.ts has the order. */
export const settings = resolve(defaults, customer.settings, config);

export const teams = customer.teams.map(({ id }) => id);

/** Each team's name, by its id. */
export const teamLabels: Record<string, string> = Object.fromEntries(
  customer.teams.map(({ id, label }) => [id, label]),
);

/** The teams employees can ask, as a phrase: "Engineering, Finance or IT". */
export function teamList({ teams }: Customer): string {
  return new Intl.ListFormat("en-GB", { type: "disjunction" }).format(
    teams
      .filter((team) => team.helpsEmployees)
      .map(({ label }) => label)
      .sort((a, b) => a.localeCompare(b, "en")),
  );
}
