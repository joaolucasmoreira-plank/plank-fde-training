"use client";

import { useUIStream } from "@json-render/react";
import Link from "next/link";
import { useRef, useState } from "react";

import { GeneratedUI } from "@/components/generated-ui";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { maxPromptLength } from "@/lib/interface-spec";
import { fileRequest } from "@/lib/requests/actions";

/** WorkBot's take on the curriculum's 3 scenarios: a dashboard, an intake form, a timeline. */
const examples = [
  {
    label: "An operations dashboard",
    prompt:
      "An operations dashboard: open requests by team and by priority, with the latest requests in a table",
  },
  {
    label: "A form to log a vendor onboarding request for the finance team",
    prompt:
      "A form to log a vendor onboarding request for the finance team, which files it as a request",
  },
  {
    label: "A timeline of the latest requests",
    prompt:
      "A timeline of the latest requests, with each one's team, priority and status",
  },
] as const;

/** What /api/generate's error bodies say, in words for the page. */
const errorMessages: Record<string, string> = {
  "Sign in first": "Your session ended. Sign in again to build pages.",
  "Too many requests":
    "You've asked for a lot of pages lately. Try again in a few minutes.",
  "The model isn't available": "WorkBot can't build pages right now.",
  "The database didn't answer":
    "WorkBot can't read the requests right now. Try again.",
  "Invalid request":
    "WorkBot couldn't read that description. Change it and try again.",
};

type Notice = { tone: "info" | "error"; text: string; link?: boolean };

/**
 * Builds a page from a description, through /api/generate, and draws it as
 * it streams in. With a page on screen, a new description changes it; New
 * page starts over. A form on the page files real requests.
 */
export function Generator() {
  const [prompt, setPrompt] = useState<string>(examples[0].prompt);
  const [notice, setNotice] = useState<Notice | null>(null);
  // A new page gets a new key, so GeneratedUI starts with an empty store.
  const [page, setPage] = useState(0);
  const filing = useRef(false);
  // The page an edit started from, as JSON, to tell whether any patch came
  // back; null for a new page.
  const sent = useRef<string | null>(null);

  const { spec, isStreaming, send, clear } = useUIStream({
    api: "/api/generate",
    onComplete: (done) => {
      if (!done.root || !done.elements[done.root]) {
        setNotice({
          tone: "error",
          text: "No page came back. Try describing it another way.",
        });
      } else if (sent.current === JSON.stringify(done)) {
        setNotice({
          tone: "error",
          text: "Nothing changed. Try describing the change another way.",
        });
      }
    },
    onError: (error) => {
      // The stream is read with fetch: a TypeError is a stream the server
      // cut short, or no answer at all when nothing was drawn yet.
      const drawn =
        Boolean(spec?.root) &&
        (sent.current === null || sent.current !== JSON.stringify(spec));
      if (error instanceof TypeError) {
        setNotice({
          tone: "error",
          text: drawn
            ? "This page was cut short, so what's shown may be incomplete. Press New page to start over."
            : "WorkBot couldn't be reached. Check your connection and try again.",
        });
        return;
      }
      // An edit sends the page on screen, which a cut-short stream can leave
      // unreadable: starting over is what helps then, not a new description.
      const text =
        error.message === "Invalid request" && sent.current !== null
          ? "WorkBot couldn't read that change. Change the description, or press New page to start over."
          : (errorMessages[error.message] ??
            "Something went wrong. Try again.");
      setNotice({ tone: "error", text });
    },
  });

  const onScreen = Boolean(spec?.root);

  function build(description: string, fresh: boolean) {
    const text = description.trim();
    if (!text || isStreaming) return;
    setNotice(null);
    if (fresh || !spec?.root) {
      sent.current = null;
      setPage((n) => n + 1);
      void send(text);
    } else {
      sent.current = JSON.stringify(spec);
      void send(text, { previousSpec: spec });
    }
  }

  function startOver() {
    clear();
    setNotice(null);
    setPage((n) => n + 1);
    setPrompt("");
  }

  async function submitRequest(params: unknown) {
    if (filing.current) return;
    filing.current = true;
    setNotice({ tone: "info", text: "Filing the request…" });
    try {
      const result = await fileRequest(params);
      if (result.ok) {
        setNotice({ tone: "info", text: "Request filed.", link: true });
      } else if (result.formError) {
        setNotice({ tone: "error", text: result.formError });
      } else {
        const problems = Object.values(result.errors ?? {}).join(" ");
        setNotice({
          tone: "error",
          text: `The request wasn't filed. ${problems}`.trim(),
        });
      }
    } catch {
      setNotice({
        tone: "error",
        text: "WorkBot couldn't file the request. Try again.",
      });
    } finally {
      filing.current = false;
    }
  }

  return (
    <div className="flex flex-col gap-8">
      <form
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          build(prompt, false);
        }}
      >
        <Label htmlFor="prompt" className="sr-only">
          {onScreen ? "What to change" : "What to build"}
        </Label>
        <Textarea
          id="prompt"
          value={prompt}
          onChange={(event) => setPrompt(event.target.value)}
          maxLength={maxPromptLength}
          rows={3}
          placeholder={
            onScreen
              ? "Describe what to change, such as: make the charts pies"
              : "Describe a dashboard, a form or a timeline"
          }
        />
        <div className="flex flex-wrap items-center gap-2">
          <Button type="submit" disabled={isStreaming || !prompt.trim()}>
            {isStreaming ? "Generating…" : "Generate"}
          </Button>
          {onScreen && !isStreaming ? (
            <Button type="button" variant="outline" onClick={startOver}>
              New page
            </Button>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {examples.map((example) => (
            <Button
              key={example.label}
              type="button"
              variant="outline"
              size="sm"
              className="rounded-full"
              disabled={isStreaming}
              onClick={() => {
                setPrompt(example.prompt);
                build(example.prompt, true);
              }}
            >
              {example.label}
            </Button>
          ))}
        </div>
      </form>

      <div aria-live="polite" className="text-sm empty:hidden">
        {notice ? (
          <p
            className={
              notice.tone === "error"
                ? "text-destructive"
                : "text-muted-foreground"
            }
          >
            {notice.text}
            {notice.link ? (
              <>
                {" "}
                <Link href="/requests" className="underline underline-offset-4">
                  See it in Requests
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
      </div>

      {isStreaming && !onScreen ? (
        <p className="text-sm text-muted-foreground">Building the page…</p>
      ) : null}

      <div aria-busy={isStreaming}>
        <GeneratedUI
          key={page}
          spec={spec}
          loading={isStreaming}
          onSubmitRequest={submitRequest}
        />
      </div>
    </div>
  );
}
