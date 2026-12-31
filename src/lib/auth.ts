import "server-only";

import {
  createAuthServer,
  extractNeonAuthCookies,
  type NeonAuthServer,
  type RequestContext,
} from "@neon/auth/server";
import { cookies, headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { SESSION_COOKIE, signInUrl } from "@/lib/auth-paths";
import { config } from "@/lib/config";
import { reasonOf } from "@/lib/db";
import { atLeast, type Level } from "@/lib/levels";
import { personOf, type Person } from "@/lib/people";

// Who is signed in, and what they may do. Neon Auth (config.neonAuth) holds the
// accounts and signs the session cookies; the list in src/lib/people.ts says
// who gets in, and their access level. Every page, Server Action and route
// checks here first, and names the level it needs, and so does every Server
// Component it renders: a layout alone doesn't guard what renders under it.

/** A signed-in person who may use WorkBot, as the list has them. */
export type User = Person;

/**
 * What Neon Auth reads and writes for the request being served: its Neon Auth
 * cookies and headers, through next/headers.
 */
async function requestContext(): Promise<RequestContext> {
  const cookieStore = await cookies();
  const headerStore = await headers();
  return {
    getCookies: () => extractNeonAuthCookies(headerStore),
    setCookie(name, value, options) {
      try {
        cookieStore.set(name, value, options);
      } catch {
        // A Server Component can't set cookies; only Server Actions and
        // routes can. Neon Auth sets them when it refreshes the session
        // cache, which is only an optimization: the next action or route
        // refreshes it, and until then each check asks Neon Auth instead.
      }
    },
    getHeader: (name) => headerStore.get(name),
    getOrigin: () =>
      headerStore.get("origin") ??
      headerStore.get("referer")?.split("/").slice(0, 3).join("/") ??
      "",
    getFramework: () => "nextjs",
  };
}

let server: NeonAuthServer | undefined;

/** The Neon Auth client, or undefined when it isn't configured. */
export function neonAuth(): NeonAuthServer | undefined {
  if (!config.neonAuth) return undefined;
  server ??= createAuthServer({
    baseUrl: config.neonAuth.baseUrl,
    cookieSecret: config.neonAuth.cookieSecret,
    context: requestContext,
  });
  return server;
}

/** What a Neon Auth call answers: its data, or the error it failed with. */
type Answer = { error: { message?: string; status?: number } | null };

/**
 * The email-code calls of the Neon Auth client. Its server sends them (its
 * API_ENDPOINTS list `emailOtp.sendVerificationOtp` and `signIn.emailOtp`),
 * but @neon/auth 0.8.2's NeonAuthServer type loses the email-OTP plugin's
 * methods, so this names the two that sign-in uses.
 */
export type EmailCodes = {
  emailOtp: {
    sendVerificationOtp(input: {
      email: string;
      type: "sign-in";
    }): Promise<Answer>;
  };
  signIn: { emailOtp(input: { email: string; otp: string }): Promise<Answer> };
};

/** The Neon Auth client's email-code calls, or undefined without it. */
export function emailCodes(): EmailCodes | undefined {
  return neonAuth() as EmailCodes | undefined;
}

/**
 * The person signed in, or null. Null too when Neon Auth isn't configured,
 * when the email isn't verified, or when it's no longer on the list: anyone
 * can create an account through Neon Auth's own API, so being signed in to
 * Neon Auth isn't enough. Asked once per request, and never of Neon Auth or
 * the database without a session cookie, so a signed-out visit costs no
 * network call. A failure of either counts as signed out.
 */
export const currentUser = cache(async (): Promise<User | null> => {
  const auth = neonAuth();
  if (!auth) return null;
  if (!(await cookies()).has(SESSION_COOKIE)) return null;

  let answer: Awaited<ReturnType<NeonAuthServer["getSession"]>>;
  try {
    answer = await auth.getSession();
  } catch (error) {
    console.error(
      "Couldn't read the session from Neon Auth:",
      error instanceof Error ? error.message : error,
    );
    return null;
  }
  const { data, error } = answer;
  if (error) {
    console.error("Couldn't read the session from Neon Auth:", error.message);
    return null;
  }
  const user = data?.user;
  if (!user || !user.emailVerified) return null;

  try {
    return await personOf(user.email.toLowerCase());
  } catch (error) {
    console.error("Couldn't read the list of people:", reasonOf(error));
    return null;
  }
});

/**
 * The person signed in, if they have the level that `path` (the page's own
 * path) needs. Signed out, sends the visit to sign in, then back to `path`.
 * With a lower level, renders the not-found page, so the page doesn't say it
 * exists.
 */
export async function requireUser(path: string, needed: Level): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(signInUrl(path));
  if (!atLeast(user.level, needed)) notFound();
  return user;
}
