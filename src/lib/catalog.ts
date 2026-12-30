import { defineCatalog } from "@json-render/core";
import { schema } from "@json-render/react/schema";
import { z } from "zod";

import { RequestDraft, requestModel } from "./requests/model.ts";
import { priorities } from "./requests/options.ts";

// The catalog is the contract between the prompt and the renderer: the model
// reads each component's description and props from catalog.prompt(), and the
// registry that renders them is typed by this catalog, so the two can't drift.
//
// Every prop is required and nullable, never optional, so the model sends each
// one, with null where there is nothing, instead of leaving props out.

const text = z.string();
const maybeText = z.string().nullable();
const gap = z.enum(["sm", "md", "lg"]).nullable();
const point = z.object({ label: text, value: z.number() });
const chartProps = z.object({ title: maybeText, data: z.array(point) });

function choices(values: readonly string[]) {
  return values.map((value) => `"${value}"`).join(" | ");
}

type Teams = Parameters<typeof requestModel>[0] & { assistant: string };

/**
 * The catalog for a customer, which the prompt is made from. Without one, as
 * in the browser, submit_request doesn't check the team: the API does.
 */
export const catalogOf = (customer?: Teams) =>
  defineCatalog(schema, {
    components: {
      Page: {
        props: z.object({ title: maybeText, description: maybeText }),
        slots: ["default"],
        description:
          "The outermost element of every interface. Use exactly one, as the root, with an optional title and description.",
      },
      Stack: {
        props: z.object({
          direction: z.enum(["vertical", "horizontal"]).nullable(),
          gap,
        }),
        slots: ["default"],
        description:
          "Lays its children out in one column (vertical, the default) or one row (horizontal). Use it to group elements in order.",
      },
      Grid: {
        props: z.object({ columns: z.number().int().min(2).max(4), gap }),
        slots: ["default"],
        description:
          "Lays its children out in 2 to 4 equal columns. Use it for rows of metrics or cards side by side.",
      },
      Card: {
        props: z.object({ title: maybeText, description: maybeText }),
        slots: ["default"],
        description:
          "A bordered box that groups related content under an optional title. Use it to set one topic apart from the rest.",
      },
      Heading: {
        props: z.object({
          text,
          level: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
        }),
        description:
          "A section title. Use level 1 once at most, 2 for sections, 3 for subsections.",
      },
      Text: {
        props: z.object({
          text,
          tone: z.enum(["default", "muted"]).nullable(),
        }),
        description:
          "A paragraph of plain text. Use muted for secondary notes such as sources or dates.",
      },
      Metric: {
        props: z.object({
          label: text,
          value: z.union([z.string(), z.number()]),
          detail: maybeText,
        }),
        description:
          'One key number with its label, such as "Open requests: 17" or "Spend: $1,240". The value is a number or preformatted text; detail adds context such as "+12% this week".',
      },
      Progress: {
        props: z.object({
          label: maybeText,
          value: z.number().min(0).max(100),
        }),
        description:
          "A bar showing how far something has got, as a percentage from 0 to 100. Use it for completion or usage against a limit.",
      },
      Badge: {
        props: z.object({
          text,
          tone: z.enum(["neutral", "info", "success", "warning", "danger"]),
        }),
        description:
          "A short inline label for a status or category, such as a request's status or team. Pick the tone by meaning: success for done, warning for at risk, danger for blocked.",
      },
      Alert: {
        props: z.object({
          title: text,
          description: maybeText,
          tone: z.enum(["info", "success", "warning", "danger"]),
        }),
        description:
          "A highlighted message the reader must not miss, such as a warning, an error or a confirmation. Use it sparingly, once or twice per interface.",
      },
      Link: {
        props: z.object({ text, href: maybeText }),
        description: `A link to another ${customer?.assistant ?? "WorkBot"} page, such as a filed request. href is a path on this site that starts with "/"; anything else shows nothing.`,
      },
      Table: {
        props: z.object({
          caption: maybeText,
          columns: z.array(text),
          rows: z.array(z.array(z.union([z.string(), z.number()]))),
        }),
        description:
          "Rows of records with the same fields, such as a list of requests. Each row has one cell per column, in the same order.",
      },
      BarChart: {
        props: chartProps,
        description:
          "Compares one number across categories, such as requests per team. Each point is a category label and its value.",
      },
      LineChart: {
        props: chartProps,
        description:
          "Shows how one number changes over time, such as requests per day. Each point is a time label and its value, in time order.",
      },
      PieChart: {
        props: chartProps,
        description:
          "Shows how a whole splits into a few parts, such as requests by priority. Use it only for up to 6 parts that add up to a meaningful total.",
      },
      Timeline: {
        props: z.object({
          items: z.array(
            z.object({ title: text, date: maybeText, description: maybeText }),
          ),
        }),
        description:
          "Events in the order they happened, such as a request's history or a project's milestones. List items oldest first.",
      },
      Tabs: {
        props: z.object({ labels: z.array(text), value: maybeText }),
        slots: ["default"],
        description:
          'Splits content into views the reader switches between. Give one label per tab and one child per tab, in the same order. value is the selected label: bind it to state, such as { "$bindState": "/tab" }, so a visible condition elsewhere can read it.',
      },
      Form: {
        props: z.object({ title: maybeText }),
        slots: ["default"],
        description:
          "Groups input fields and the Button that submits them. Use it when the reader should send information, such as filing a request.",
      },
      Input: {
        props: z.object({
          label: text,
          value: maybeText,
          placeholder: maybeText,
          error: maybeText,
        }),
        description:
          "A one-line text field inside a Form, such as a title. Bind its value to state so the submit action can read it. error is shown under the field.",
      },
      Textarea: {
        props: z.object({
          label: text,
          value: maybeText,
          placeholder: maybeText,
          error: maybeText,
        }),
        description:
          "A multi-line text field inside a Form, for longer answers such as a request's details. Bind its value to state. error is shown under the field.",
      },
      Select: {
        props: z.object({
          label: text,
          value: maybeText,
          options: z.array(text),
          error: maybeText,
        }),
        description:
          "A choice of one option from a fixed list inside a Form, such as a team or a priority. For a field submit_request reads, list exactly the values it accepts. Bind its value to state. error is shown under the field.",
      },
      Checkbox: {
        props: z.object({ label: text, checked: z.boolean().nullable() }),
        description:
          "A yes-or-no choice inside a Form, such as a confirmation. Bind checked to state.",
      },
      Button: {
        props: z.object({
          label: text,
          variant: z.enum(["primary", "secondary"]).nullable(),
        }),
        events: ["press"],
        description:
          "A button that runs an action when pressed. Use primary for the main action, such as submitting a Form, and bind its press event to that action.",
      },
    },
    actions: {
      submit_request: {
        params: customer
          ? requestModel(customer).requestInputSchema
          : RequestDraft,
        description: `Files a new request with ${customer?.assistant ?? "WorkBot"} from a Form. Params: { title: string (1 to 120 characters), details: string (1 to 2000 characters), team: ${customer ? choices(customer.teams) : "string"}, priority: ${choices(priorities)} }. Pass each field from the state its input is bound to. What happened is written to state at /submission, for the page to show.`,
      },
    },
  });

/** The components and the action, for what draws or checks a page and prompts no model. */
export const catalog = catalogOf();

// catalog.prompt() prints a nullable prop as optional ("title?: string") and
// its examples use empty props, so these rules tell the model what that means.
export const catalogRules = [
  'Send every prop a component lists, including the ones marked with "?". A "?" means the prop may be null, not that it may be left out: use null where there is nothing to show.',
  "Never send empty props ({}) for a component that lists props, whatever the examples above show.",
  // submit_request writes what happened to /submission (src/lib/requests/
  // file-from-page.ts), and the page only shows it if the model binds it.
  'Every Form whose Button runs submit_request shows what happened, right after that Button: an Alert with title { "$state": "/submission/message" }, tone { "$state": "/submission/tone" } and description null, visible { "$state": "/submission/status" }; and a Link with text "Open the request" and href { "$state": "/submission/link" }, visible { "$state": "/submission/status", "eq": "filed" }.',
  'In that Form, bind the error of each field submit_request reads to { "$state": "/submission/errors/<param>" }, where <param> is the param it fills: title, details, team or priority. Use null for the error of any other field.',
  "Never put /submission in the state you send: submit_request writes it.",
];
