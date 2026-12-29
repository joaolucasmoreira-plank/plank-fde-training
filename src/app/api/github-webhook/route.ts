import { config } from "@/lib/config";
import { databaseUnavailable, reasonOf } from "@/lib/db";
import { signedByGitHub } from "@/lib/github";
import { invalid, readCapped } from "@/lib/json-body";
import { receiveIssue, ticketSource } from "@/lib/tickets";

import {
  Delivery,
  PostGithubWebhookRequest,
  type PostGithubWebhookResponse,
  type RejectedGithubWebhookResponse,
} from "./types";

/** An issue's text is at most 65,536 characters, so a delivery is far smaller. */
const MAX_BODY_BYTES = 1024 * 1024;

const noStore = { "Cache-Control": "no-store" };

const reject = (status: 401 | 413 | 503, error: string) =>
  Response.json({ error } satisfies RejectedGithubWebhookResponse, {
    status,
    headers: noStore,
  });

/** Not about a ticket, so there is nothing to do. */
const ignored = () => new Response(null, { status: 204, headers: noStore });

/** GitHub calls this, never a person: its signature takes the place of the sign-in. */
export async function POST(request: Request) {
  const secret = config.githubWebhookSecret;
  const repository = ticketSource();
  if (!secret || !repository) return reject(503, "The webhook is off");

  const body = await readCapped(request, MAX_BODY_BYTES);
  if (body === null) return reject(413, "Body is too large");
  if (
    body === "failed" ||
    !signedByGitHub(body, request.headers.get("x-hub-signature-256"), secret)
  ) {
    return reject(401, "Wrong signature");
  }
  if (request.headers.get("x-github-event") !== "issues") return ignored();

  let json: unknown;
  try {
    json = JSON.parse(body.toString("utf8"));
  } catch {
    return invalid([{ path: [], message: "Body must be valid JSON" }]);
  }
  const delivery = Delivery.safeParse(json);
  if (!delivery.success) return invalid(delivery.error.issues);
  // GitHub's names ignore the letter case.
  if (
    delivery.data.repository.full_name.toLowerCase() !==
    repository.toLowerCase()
  ) {
    return ignored();
  }
  const parsed = PostGithubWebhookRequest.safeParse(json);
  if (!parsed.success) return invalid(parsed.error.issues);

  try {
    await receiveIssue(parsed.data.action, parsed.data.issue, repository);
  } catch (error) {
    if (!databaseUnavailable(error)) throw error;
    console.error("The webhook couldn't save a ticket:", reasonOf(error));
    return reject(503, "The database didn't answer");
  }
  return Response.json({ ok: true } satisfies PostGithubWebhookResponse, {
    headers: noStore,
  });
}
