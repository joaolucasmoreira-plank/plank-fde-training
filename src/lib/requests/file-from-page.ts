import { z } from "zod";

import { minutesToWait } from "@/lib/wait";

import { RequestDraft } from "./model";

// What this reads of POST /api/requests's answers. Its own schemas check the
// customer's teams, which stay on the server.
const Filed = z.object({
  request: z.object({ id: z.uuid(), title: z.string() }),
});
const Refused = z.object({
  issues: z.array(
    z.object({
      path: z.array(z.union([z.string(), z.number()])),
      message: z.string(),
    }),
  ),
});

const fields = ["title", "details", "team", "priority"] as const;

type Field = (typeof fields)[number];

/**
 * What a generated page shows about filing a request, kept in its state at
 * /submission: the catalog's prompt tells the model to bind an Alert to
 * message and tone, a Link to link, and each field's error to errors.
 */
export type Submission = {
  status: "filing" | "filed" | "failed";
  /** Matches the Alert's tones, so the Alert can bind to it. */
  tone: "info" | "success" | "danger";
  message: string;
  /** The new request's page, once it's filed. */
  link: string | null;
  /** One message per field that failed. */
  errors: Partial<Record<Field, string>>;
};

export const filing: Submission = {
  status: "filing",
  tone: "info",
  message: "Filing the request…",
  link: null,
  errors: {},
};

function failed(
  message: string,
  errors: Partial<Record<Field, string>> = {},
): Submission {
  return { status: "failed", tone: "danger", message, link: null, errors };
}

/** The first message for each request field, from a list of issues. */
function fieldErrors(
  issues: readonly { path: readonly PropertyKey[]; message: string }[],
) {
  const errors: Partial<Record<Field, string>> = {};
  for (const { path, message } of issues) {
    const field = fields.find((name) => name === path[0]);
    if (field && !errors[field]) errors[field] = message;
  }
  return errors;
}

/**
 * Values that fail: the message names each problem itself, so it explains the
 * failure even on a page whose fields don't show their errors.
 */
function invalid(errors: Partial<Record<Field, string>>): Submission {
  const problems = Object.values(errors);
  return failed(
    problems.length > 0
      ? ["The request wasn't filed.", ...problems].join(" ")
      : "The request wasn't filed. Check the values and try again.",
    errors,
  );
}

/**
 * Files a request from a form on a generated page (the submit_request
 * action). The params come from the page, which a model wrote, so they're
 * checked first, and values that fail never leave the browser. The rest go to POST /api/requests, which signs in, checks
 * them again with the team and counts the limit; its answer becomes what the page shows.
 */
export async function fileFromPage(
  params: unknown,
  assistant: string,
  post: typeof fetch = fetch,
): Promise<Submission> {
  const parsed = RequestDraft.safeParse(params);
  if (!parsed.success) {
    return invalid(fieldErrors(parsed.error.issues));
  }

  let response: Response;
  try {
    response = await post("/api/requests", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(parsed.data),
    });
  } catch {
    return failed(
      `${assistant} couldn't be reached. Check your connection and try again.`,
    );
  }

  const body: unknown = await response.json().catch(() => null);
  switch (response.status) {
    case 201: {
      const created = Filed.safeParse(body);
      if (!created.success) break;
      const { id, title } = created.data.request;
      return {
        status: "filed",
        tone: "success",
        message: `Filed: ${title}`,
        link: `/requests/${id}`,
        errors: {},
      };
    }
    case 400: {
      const refused = Refused.safeParse(body);
      return invalid(refused.success ? fieldErrors(refused.data.issues) : {});
    }
    case 401:
      return failed("Your session ended. Sign in again to file requests.");
    case 429: {
      const seconds = Number(response.headers.get("Retry-After"));
      const wait = Number.isFinite(seconds) && seconds > 0 ? seconds : 60;
      return failed(
        `You've filed too many requests. Try again in ${minutesToWait(wait)}.`,
      );
    }
    case 503:
      return failed(`${assistant} can't save right now. Try again.`);
  }
  return failed(`${assistant} couldn't file the request. Try again.`);
}
