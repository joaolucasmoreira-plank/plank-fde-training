"use client";

import { useActionState } from "react";

import { PendingButton } from "@/components/pending-button";
import { FormError } from "@/components/people-forms";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { connectGitHub } from "@/lib/github-token-actions";

/** Takes a GitHub token, which React empties from the box after each try. */
export function GitHubTokenForm({ replaces }: { replaces: boolean }) {
  const [{ error }, action] = useActionState(connectGitHub, {});
  return (
    <form action={action} className="flex flex-col gap-3">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-end">
        <div className="flex flex-1 flex-col gap-2">
          <Label htmlFor="github-token">
            {replaces ? "New GitHub token" : "GitHub token"}
          </Label>
          <Input
            id="github-token"
            name="token"
            type="password"
            autoComplete="off"
            placeholder="github_pat_…"
            required
          />
        </div>
        <PendingButton busy="Checking…">
          {replaces ? "Replace" : "Connect"}
        </PendingButton>
      </div>
      <FormError message={error} />
    </form>
  );
}
