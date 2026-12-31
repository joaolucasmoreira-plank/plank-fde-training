import { currentUser } from "@/lib/auth";
import { atLeast, type Level } from "@/lib/levels";

/**
 * Shows its children only to people with a level, such as the links to what a
 * viewer can't open; with `signedOut`, to visitors too, whom the page sends to
 * sign in. It hides, and guards nothing: what it links to checks for itself.
 * It reads the session, so it goes in a `<Suspense>`.
 */
export async function ForLevel({
  level,
  signedOut = false,
  children,
}: {
  level: Level;
  signedOut?: boolean;
  children: React.ReactNode;
}) {
  const user = await currentUser();
  return (user ? atLeast(user.level, level) : signedOut) ? children : null;
}
