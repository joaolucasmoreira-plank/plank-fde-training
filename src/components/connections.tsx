import { connection } from "next/server";

import { GitHubTokenForm } from "@/components/github-token-form";
import { PendingButton } from "@/components/pending-button";
import { requireUser } from "@/lib/auth";
import { config } from "@/lib/config";
import { customer } from "@/lib/customer";
import { disconnectGitHub } from "@/lib/github-token-actions";
import { connectedTokens } from "@/lib/github-tokens";
import { atLeast } from "@/lib/levels";

const day = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  month: "short",
  year: "numeric",
  timeZone: "UTC",
});

/**
 * An admin's own GitHub token: connect, replace or disconnect it. Shows
 * nothing to anyone else, or without a ticketing system.
 */
export async function Connections() {
  const { email, level } = await requireUser("/settings", "viewer");
  const repository = customer.ticketRepository;
  if (!atLeast(level, "admin") || !repository) return null;
  await connection();
  const token = (await connectedTokens()).find(
    (one) => one.email === email.toLowerCase(),
  );
  return (
    <section className="flex flex-col gap-6">
      <div className="flex flex-col gap-1">
        <h2 className="text-muted-foreground">Connections</h2>
        <p className="text-sm text-muted-foreground">
          Connect your GitHub token to file tickets and comments as you, from
          the assistant in the admin area. The terminal chat uses it too, when
          you start it with <code>pnpm chat --as {email}</code> on the same
          database as this page.
        </p>
      </div>
      {token && (
        <div className="flex items-center justify-between gap-4">
          <p>
            GitHub <span className="font-mono">…{token.last4}</span>, connected{" "}
            {day.format(token.connectedAt)}
          </p>
          <form action={disconnectGitHub}>
            <PendingButton variant="ghost" size="sm" busy="Disconnecting…">
              Disconnect
            </PendingButton>
          </form>
        </div>
      )}
      {config.secretsKey ? (
        <div className="flex flex-col gap-3">
          <GitHubTokenForm replaces={token !== undefined} />
          <p className="text-sm text-muted-foreground">
            <a
              href="https://github.com/settings/personal-access-tokens/new"
              target="_blank"
              rel="noreferrer"
              className="underline underline-offset-4"
            >
              Make a fine-grained token on GitHub
            </a>{" "}
            for only {repository}, with the Issues permission set to Read and
            write. It’s saved encrypted and never shown again.
          </p>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          Tokens can’t be saved here until SECRETS_KEY is set.
        </p>
      )}
    </section>
  );
}
