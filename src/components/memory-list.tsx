import { connection } from "next/server";

import { customer } from "@/lib/customer";
import { ForgetEverything } from "@/components/forget-everything";
import { PendingButton } from "@/components/pending-button";
import { requireUser } from "@/lib/auth";
import { listSavedMemories, type MemoryKind } from "@/lib/memory";
import { forgetMemory } from "@/lib/memory-actions";

const groups: { kind: MemoryKind; title: string }[] = [
  { kind: "preference", title: "Preferences" },
  { kind: "fact", title: "Facts" },
];

/**
 * What WorkBot remembers about the signed-in person, grouped by kind and
 * newest first, each with a Forget button that works without JavaScript;
 * then one to forget everything. Signed out, sends the visit to sign in.
 * Reads the memories on every visit, so a forgotten one is gone at once.
 */
export async function MemoryList() {
  const { email } = await requireUser("/settings", "viewer");
  await connection();
  const memories = await listSavedMemories(email);
  if (memories.length === 0) {
    return (
      <p className="text-sm text-muted-foreground">
        {customer.assistant} doesn’t remember anything about you yet.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-8">
      {groups.map(({ kind, title }) => {
        const inGroup = memories.filter((memory) => memory.kind === kind);
        if (inGroup.length === 0) return null;
        return (
          <section key={kind} className="flex flex-col gap-2">
            <h3 className="text-sm text-muted-foreground">{title}</h3>
            <ul className="flex flex-col">
              {inGroup.map(({ id, text }) => (
                <li
                  key={id}
                  className="flex items-center justify-between gap-4 py-1"
                >
                  <span className="min-w-0 break-words">{text}</span>
                  <form action={forgetMemory.bind(null, id)}>
                    <PendingButton
                      variant="ghost"
                      size="sm"
                      aria-label={`Forget “${text}”`}
                    >
                      Forget
                    </PendingButton>
                  </form>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <ForgetEverything />
    </div>
  );
}
