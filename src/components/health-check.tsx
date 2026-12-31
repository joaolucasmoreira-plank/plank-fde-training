"use client";

import { useRef, useState, type MouseEvent } from "react";

import {
  GetHealthResponse,
  UnavailableHealthResponse,
} from "@/app/api/health/types";
import { Badge } from "@/components/ui/badge";
import { buttonVariants } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

type Health =
  | { state: "checking" }
  | { state: "failed" }
  | GetHealthResponse
  | UnavailableHealthResponse;

/** Reads `/api/health`, and fails on any answer its schemas don't describe. */
async function checkHealth(signal: AbortSignal): Promise<Health> {
  try {
    const response = await fetch("/api/health", { cache: "no-store", signal });
    const schema =
      response.status === 200
        ? GetHealthResponse
        : response.status === 503
          ? UnavailableHealthResponse
          : null;
    const parsed = schema?.safeParse(await response.json());
    return parsed?.success ? parsed.data : { state: "failed" };
  } catch {
    return { state: "failed" };
  }
}

/**
 * The home page's Health check button: it opens a dialog that asks
 * `/api/health` each time. Without JavaScript it stays a link to the JSON.
 */
export function HealthCheck() {
  const [open, setOpen] = useState(false);
  const [health, setHealth] = useState<Health>({ state: "checking" });
  const request = useRef<AbortController | null>(null);

  function change(next: boolean) {
    setOpen(next);
    request.current?.abort();
    request.current = null;
    if (!next) return;
    const controller = new AbortController();
    request.current = controller;
    setHealth({ state: "checking" });
    void checkHealth(controller.signal).then((result) => {
      if (!controller.signal.aborted) setHealth(result);
    });
  }

  function openDialog(event: MouseEvent<HTMLAnchorElement>) {
    // Cmd, Ctrl, Shift or Alt still opens the JSON, in a new tab or window.
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) {
      return;
    }
    event.preventDefault();
    change(true);
  }

  return (
    <>
      <a
        href="/api/health"
        onClick={openDialog}
        className={buttonVariants({
          size: "lg",
          variant: "outline",
          className: "px-4",
        })}
      >
        Health check
      </a>
      <Dialog open={open} onOpenChange={change}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Health check</DialogTitle>
            <DialogDescription>
              Whether the server and its database answer right now.
            </DialogDescription>
          </DialogHeader>
          {/* One live region for the whole check, so screen readers announce the result. */}
          <div role="status">
            <HealthResult health={health} />
          </div>
        </DialogContent>
      </Dialog>
    </>
  );
}

function HealthResult({ health }: { health: Health }) {
  if ("state" in health) {
    return (
      <p className="text-muted-foreground">
        {health.state === "checking"
          ? "Checking…"
          : "Couldn't check the server. Try again in a moment."}
      </p>
    );
  }

  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-2">
      <dt className="text-muted-foreground">Server</dt>
      <dd>
        <Badge>OK</Badge>
      </dd>
      <dt className="text-muted-foreground">Database</dt>
      <dd>
        {health.database === "ok" ? (
          <Badge>OK</Badge>
        ) : (
          <Badge variant="destructive">Unreachable</Badge>
        )}
      </dd>
      {health.status === "ok" && health.commit && (
        <>
          <dt className="text-muted-foreground">Commit</dt>
          <dd className="font-mono">{health.commit}</dd>
        </>
      )}
    </dl>
  );
}
