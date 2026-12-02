import { asc, eq } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { APIError, createAuthMiddleware } from "better-auth/api";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { nextCookies } from "better-auth/next-js";
import { magicLink } from "better-auth/plugins/magic-link";
import { organization } from "better-auth/plugins/organization";
import { customAlphabet } from "nanoid";
import { headers } from "next/headers";
import { isSafeRelativePath } from "../lib/safe-next";
import { sendSignInEmail } from "./auth-email";
import { getDb } from "./db/client";
import * as schema from "./db/schema";
import { env } from "./env";
import { checkRateLimit } from "./ingest/rate-limit";

export const SIGN_IN_ERROR_PATH = "/sign-in/error";

const slugId = customAlphabet("0123456789abcdefghijklmnopqrstuvwxyz", 10);

function workspaceName(user: { name?: string | null; email: string }) {
  const owner = user.name?.trim() || user.email.split("@")[0];
  return `${owner}'s workspace`;
}

/** Creates a personal workspace owned by the user and returns its id. */
async function createPersonalWorkspace(user: { id: string; name?: string | null; email: string }) {
  const org = await auth.api.createOrganization({
    body: { name: workspaceName(user), slug: `ws-${slugId()}`, userId: user.id },
  });
  return org?.id;
}

const TOO_MANY_EMAILS = "Too many sign-in emails. Try again later.";

/** 5 emails/hour per address and 20/hour per client IP. checkRateLimit fails open. */
async function limitMagicLinks(body: unknown, headers: Headers | undefined) {
  const raw = (body as { email?: unknown } | null)?.email;
  const email = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  const ip = headers?.get("x-forwarded-for")?.split(",")[0]?.trim() || "unknown";
  const results = await Promise.all([
    checkRateLimit("magic-ip", ip),
    email ? checkRateLimit("email", email) : Promise.resolve({ ok: true as const }),
  ]);
  if (results.some((r) => !r.ok)) throw new APIError("TOO_MANY_REQUESTS", { message: TOO_MANY_EMAILS });
}

const e = env();

export const auth = betterAuth({
  secret: e.BETTER_AUTH_SECRET,
  baseURL: e.BETTER_AUTH_URL,
  database: drizzleAdapter(getDb(), { provider: "pg", schema }),
  socialProviders:
    e.GOOGLE_CLIENT_ID && e.GOOGLE_CLIENT_SECRET
      ? {
          google: {
            clientId: e.GOOGLE_CLIENT_ID,
            clientSecret: e.GOOGLE_CLIENT_SECRET,
            // Profiles can lack a name; user.name is NOT NULL, and "" makes the
            // workspace hook fall back to the email local part.
            mapProfileToUser: (profile) => ({ name: profile.name ?? "" }),
          },
        }
      : {},
  plugins: [
    magicLink({
      expiresIn: 600,
      sendMagicLink: ({ email, url }) => sendSignInEmail(email, url),
    }),
    organization(),
    nextCookies(), // must stay last
  ],
  hooks: {
    before: createAuthMiddleware(async (ctx) => {
      if (ctx.path === "/sign-in/magic-link") {
        await limitMagicLinks(ctx.body, ctx.headers);
        // Only same-origin relative redirects after sign-in (no open redirects).
        const body = (ctx.body ?? {}) as Record<string, unknown>;
        for (const key of ["callbackURL", "newUserCallbackURL", "errorCallbackURL"]) {
          const value = body[key];
          if (value !== undefined && (typeof value !== "string" || !isSafeRelativePath(value))) {
            throw new APIError("FORBIDDEN", { message: `Invalid ${key}` });
          }
        }
      }
      if (ctx.path === "/magic-link/verify") {
        // Bad, expired or reused links always land on our error page.
        return { context: { query: { ...ctx.query, errorCallbackURL: SIGN_IN_ERROR_PATH } } };
      }
    }),
  },
  databaseHooks: {
    user: {
      create: {
        // Every new user gets a personal workspace they own.
        async after(user) {
          await createPersonalWorkspace(user);
        },
      },
    },
    session: {
      create: {
        // No session exists when the workspace is created, so new sessions pick
        // the user's first workspace as the active organization. A user left with
        // no workspace (e.g. a failed sign-up hook) gets a new personal one.
        async before(session) {
          const [first] = await getDb()
            .select({ organizationId: schema.member.organizationId })
            .from(schema.member)
            .where(eq(schema.member.userId, session.userId))
            .orderBy(asc(schema.member.createdAt))
            .limit(1);
          let organizationId = first?.organizationId;
          if (!organizationId) {
            const [user] = await getDb()
              .select({ id: schema.user.id, name: schema.user.name, email: schema.user.email })
              .from(schema.user)
              .where(eq(schema.user.id, session.userId))
              .limit(1);
            if (user) organizationId = await createPersonalWorkspace(user);
          }
          if (!organizationId) return;
          return { data: { ...session, activeOrganizationId: organizationId } };
        },
      },
    },
  },
});

export type AppSession = {
  user: { id: string; email: string; name: string };
  activeOrganizationId: string;
};

export async function getSessionFromHeaders(h: Headers): Promise<AppSession | null> {
  const result = await auth.api.getSession({ headers: h });
  if (!result) return null;
  const { user, session } = result;
  return {
    user: { id: user.id, email: user.email, name: user.name },
    activeOrganizationId: session.activeOrganizationId ?? "",
  };
}

/** The signed-in user for the current request, or null. */
export async function getSession(): Promise<AppSession | null> {
  return getSessionFromHeaders(await headers());
}

/** Ends the current session and clears its cookie. */
export async function signOut(): Promise<void> {
  await auth.api.signOut({ headers: await headers() });
}
