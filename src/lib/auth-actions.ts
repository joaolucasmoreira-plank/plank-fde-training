"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";

import { customer } from "@/lib/customer";
import { emailCodes, neonAuth } from "@/lib/auth";
import { safeNext } from "@/lib/auth-paths";
import { personOf } from "@/lib/people";
import {
  pruneSignInCounts,
  signInCheckEmailLimit,
  signInCheckIpLimit,
  signInSendEmailLimit,
  signInSendIpLimit,
  takeRateLimit,
  type RateLimit,
} from "@/lib/rate-limit";

/** Where the sign-in form is, and what it shows. */
export type SignInState =
  | { step: "email"; email?: string; error?: string }
  | { step: "code"; email: string; error?: string };

const emailSchema = z.email().max(254);
const codeSchema = z.string().regex(/^\d{6}$/);

const notSetUp = `Sign-in isn't set up on this copy of ${customer.assistant}.`;

const tooMany = "Too many tries. Wait a few minutes, then try again.";
const brokenMessage = "Sign-in isn't working right now. Try again in a minute.";

/**
 * Counts one sign-in attempt, by IP address first and by email only when that
 * is allowed, and deletes the counts that have ended. Without an IP address,
 * as on a machine with no proxy, only the email is limited. The first entry of
 * x-forwarded-for is the client's: Vercel sets it and doesn't take it from the
 * client. The counts are the same whether or not the email is on the list of
 * people, which is read last.
 *
 * Accepted: someone who knows a listed address can use up its limit, and its
 * owner then waits up to 10 minutes.
 */
async function withinLimits(
  byEmail: RateLimit,
  byIp: RateLimit,
  email: string,
): Promise<"ok" | "unlisted" | "over" | "broken"> {
  try {
    await pruneSignInCounts();
    const ip = (await headers()).get("x-forwarded-for")?.split(",")[0].trim();
    if (ip && !(await takeRateLimit(byIp, ip)).allowed) return "over";
    if (!(await takeRateLimit(byEmail, email)).allowed) return "over";
    return (await personOf(email)) ? "ok" : "unlisted";
  } catch (error) {
    // Only the error's name: a message could carry the email or the address.
    console.error(
      "Sign-in couldn't read the database:",
      error instanceof Error ? error.name : "unknown error",
    );
    return "broken";
  }
}

/**
 * Signs in in two steps, without a password. First, with an email, sends a
 * 6-digit code to it, but only if it's on the list of people; the answer is
 * the same either way, so the form doesn't say who may sign in. Then, with
 * the email and the code, signs in and opens `next`. With `change` set, goes
 * back to the first step, keeping the email, to use another one.
 */
export async function signIn(
  previous: SignInState,
  formData: FormData,
): Promise<SignInState> {
  const auth = emailCodes();
  const rawEmail = formData.get("email");
  const parsedEmail = emailSchema.safeParse(
    typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "",
  );
  if (!parsedEmail.success) {
    return { step: "email", error: "Enter a valid email address." };
  }
  const email = parsedEmail.data;
  if (formData.get("change") !== null) return { step: "email", email };
  if (!auth) return { step: "email", email, error: notSetUp };

  const rawCode = formData.get("code");
  if (rawCode === null) {
    // "Send a new code" posts these same fields: stay on the step it was on.
    const stay = { step: previous.step, email } as SignInState;
    const limits = await withinLimits(
      signInSendEmailLimit,
      signInSendIpLimit,
      email,
    );
    if (limits === "over") return { ...stay, error: tooMany };
    if (limits === "broken") return { ...stay, error: brokenMessage };
    if (limits === "ok") {
      // Logged, but answered like a sent code: a different answer here would
      // tell anyone probing the form that this email is on the list.
      try {
        const { error } = await auth.emailOtp.sendVerificationOtp({
          email,
          type: "sign-in",
        });
        if (error) {
          console.error("Neon Auth didn't send a sign-in code:", error.message);
        }
      } catch (error) {
        // Only the error's name: a thrown message could carry the request.
        console.error(
          "Neon Auth didn't send a sign-in code:",
          error instanceof Error ? error.name : "unknown error",
        );
      }
    }
    return { step: "code", email };
  }

  const code = typeof rawCode === "string" ? rawCode.replace(/\s/g, "") : "";
  if (!codeSchema.safeParse(code).success) {
    return { step: "code", email, error: "Enter the 6-digit code." };
  }
  const wrongCode = {
    step: "code",
    email,
    error: "That code didn't work. Check it, or send a new one.",
  } as const;
  const limits = await withinLimits(
    signInCheckEmailLimit,
    signInCheckIpLimit,
    email,
  );
  if (limits === "over") return { step: "code", email, error: tooMany };
  if (limits === "broken") return { step: "code", email, error: brokenMessage };
  // No code went out to an email that isn't listed, so none can work.
  if (limits === "unlisted") return wrongCode;

  const broken = { step: "code", email, error: brokenMessage } as const;
  let failure: { message?: string; status?: number } | null;
  try {
    ({ error: failure } = await auth.signIn.emailOtp({ email, otp: code }));
  } catch (error) {
    // Only the error's name: a thrown message could carry the request.
    console.error(
      "Neon Auth didn't check a sign-in code:",
      error instanceof Error ? error.name : "unknown error",
    );
    return broken;
  }
  if (failure) {
    // A 4xx is the code; anything else is Neon Auth failing, and retyping a
    // right code wouldn't help.
    if (failure.status !== undefined && failure.status < 500) return wrongCode;
    console.error("Neon Auth didn't check a sign-in code:", failure.message);
    return broken;
  }

  redirect(safeNext(formData.get("next")));
}

/**
 * Signs out, then opens the home page. Ends the session at Neon Auth, and
 * deletes its cookies here too, so the browser is signed out even when Neon
 * Auth fails.
 */
export async function signOut(): Promise<void> {
  try {
    const answer = await neonAuth()?.signOut();
    if (answer?.error) {
      console.error("Neon Auth didn't sign out:", answer.error.message);
    }
  } catch (error) {
    console.error(
      "Neon Auth didn't sign out:",
      error instanceof Error ? error.message : error,
    );
  }
  // Expired with the attributes Neon Auth sets them with: a browser ignores
  // any change to a __Secure- cookie that isn't marked Secure, deletion too.
  const cookieStore = await cookies();
  for (const { name } of cookieStore.getAll()) {
    if (!name.startsWith("__Secure-neon-auth.")) continue;
    cookieStore.set({
      name,
      value: "",
      path: "/",
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      maxAge: 0,
    });
  }
  redirect("/");
}
