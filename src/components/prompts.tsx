import { connection } from "next/server";

import { NewVersionForm, SplitForm } from "@/components/prompt-forms";
import { requireUser } from "@/lib/auth";
import { versions } from "@/lib/prompts";
import { systemName, systemPrompt } from "@/lib/system-prompt";

/**
 * The chat's prompt: its versions, newest first, with their shares of traffic,
 * then a form to add one. Admins only: anyone else goes to sign in, or gets
 * the not-found page.
 */
export async function Prompts() {
  await requireUser("/admin/prompts", "admin");
  await connection();
  const all = await versions(systemName, systemPrompt);

  return (
    <>
      <SplitForm versions={all} />
      <section
        aria-labelledby="new-version"
        className="flex flex-col gap-4 border-t pt-6"
      >
        <div className="flex flex-col gap-1">
          <h2 id="new-version" className="text-lg font-semibold">
            New version
          </h2>
          <p className="text-sm text-muted-foreground">
            It gets no traffic until you give it a share.
          </p>
        </div>
        <NewVersionForm newest={all[0].text} />
      </section>
    </>
  );
}
