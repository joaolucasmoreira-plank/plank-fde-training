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

// Who is signed in. Neon Auth (config.neonAuth) holds the accounts and signs
// the session cookies; this module decides who gets in. Every page, Server
// Action and route that reads or changes requests checks here first, and so
// does every Server Component it renders: a layout alone doesn't guard what
// renders under it.

/** A signed-in person who may use WorkBot. */
export type User = {
  email: string;
  name: string;
  /** Listed in ADMIN_EMAILS, so the admin area opens for them. */
  admin: boolean;
};

/**
 * Whether `email` matches an entry of `list`: the same address, or an
 * `@domain` entry for its exact domain (not its subdomains). Case-insensitive.
 */
export function emailListed(email: string, list: readonly string[]): boolean {
  const address = email.trim().toLowerCase();
  const at = address.lastIndexOf("@");
  if (at <= 0) return false;
  const domain = address.slice(at);
  return list.some((entry) => entry === address || entry === domain);
}

/** Whether `email` may sign in: it's listed in AUTH_ALLOWED_EMAILS. */
export function emailAllowed(email: string): boolean {
  return emailListed(email, config.allowedEmails);
}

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
 * when the email isn't verified, or when it's no longer allowed: anyone can
 * create an account through Neon Auth's own API, so being signed in to Neon
 * Auth isn't enough. Asked once per request, and never of Neon Auth without
 * a session cookie, so a signed-out visit costs no network call. A Neon Auth
 * failure counts as signed out.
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

  const email = user.email.toLowerCase();
  if (!emailAllowed(email)) return null;
  return {
    email,
    name: user.name,
    admin: emailListed(email, config.adminEmails),
  };
});

/**
 * The person signed in. Without one, sends the visit to sign in, then back to
 * `path` (the page's own path).
 */
export async function requireUser(path: string): Promise<User> {
  const user = await currentUser();
  if (!user) redirect(signInUrl(path));
  return user;
}

/**
 * The person signed in, if they're an admin. Signed out, sends the visit to
 * sign in; signed in as anyone else, renders the not-found page, so the admin
 * area doesn't say it exists.
 */
export async function requireAdmin(path: string): Promise<User> {
  const user = await requireUser(path);
  if (!user.admin) notFound();
  return user;
}
