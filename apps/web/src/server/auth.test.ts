import { eq } from "drizzle-orm";
import { nanoid } from "nanoid";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { auth, getSessionFromHeaders } from "./auth";
import { __setEmailSenderForTests } from "./auth-email";
import { getDb } from "./db/client";
import { member, organization } from "./db/schema";

const BASE = "http://localhost:3000";
let sent: { to: string; url: string }[] = [];

beforeEach(() => {
  sent = [];
  __setEmailSenderForTests(async (to, url) => {
    sent.push({ to, url });
  });
});
afterEach(() => __setEmailSenderForTests(null));

const uniqueEmail = (local = "user") => `${local}.${nanoid(8).toLowerCase()}@example.com`;

async function requestLink(body: Record<string, unknown>) {
  return auth.handler(
    new Request(`${BASE}/api/auth/sign-in/magic-link`, {
      method: "POST",
      headers: { "content-type": "application/json", origin: BASE },
      body: JSON.stringify(body),
    }),
  );
}

async function openLink(url: string) {
  return auth.handler(new Request(url, { headers: { origin: BASE } }));
}

function sessionCookie(res: Response) {
  return res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .filter((c) => c.includes("session_token"))
    .join("; ");
}

async function signInWithMagicLink(email: string, name?: string) {
  const res = await requestLink({ email, name, callbackURL: "/projects" });
  expect(res.status).toBe(200);
  const link = sent.find((s) => s.to === email);
  expect(link).toBeDefined();
  const verified = await openLink(link!.url);
  return { link: link!.url, verified };
}

async function workspacesOf(userId: string) {
  return getDb()
    .select({ id: organization.id, name: organization.name, slug: organization.slug, role: member.role })
    .from(member)
    .innerJoin(organization, eq(member.organizationId, organization.id))
    .where(eq(member.userId, userId));
}

describe("auth", () => {
  it("creates a personal workspace with the user as owner on sign-up", async () => {
    const email = uniqueEmail("ada");
    const { verified } = await signInWithMagicLink(email, "Ada Lovelace");
    expect(verified.status).toBe(302);
    expect(verified.headers.get("location")).toBe(`${BASE}/projects`);
    const cookie = sessionCookie(verified);
    expect(cookie).toMatch(/session_token=/);

    const session = await getSessionFromHeaders(new Headers({ cookie }));
    expect(session).not.toBeNull();
    expect(session!.user.email).toBe(email);
    expect(session!.user.name).toBe("Ada Lovelace");

    const orgs = await workspacesOf(session!.user.id);
    expect(orgs).toHaveLength(1);
    expect(orgs[0].name).toBe("Ada Lovelace's workspace");
    expect(orgs[0].role).toBe("owner");
    expect(orgs[0].slug).toMatch(/^ws-[a-z0-9_-]{10}$/);
    expect(orgs[0].slug).toBe(orgs[0].slug.toLowerCase());
    expect(session!.activeOrganizationId).toBe(orgs[0].id);
  });

  it("names the workspace from the email local part when the Google profile has no name", async () => {
    const email = uniqueEmail("grace");
    const ctx = await auth.$context;
    // The Google provider maps a profile without a name to name "" — same createUser path.
    const user = await ctx.internalAdapter.createUser(
      { email, name: "", emailVerified: true },
      { method: "oauth", oauth: { providerId: "google", profile: { email, email_verified: true } } },
    );
    const orgs = await workspacesOf(user.id);
    expect(orgs).toHaveLength(1);
    expect(orgs[0].name).toBe(`${email.split("@")[0]}'s workspace`);
    expect(orgs[0].role).toBe("owner");
  });

  it("does not create a second workspace when an existing user signs in again", async () => {
    const email = uniqueEmail("repeat");
    const first = await signInWithMagicLink(email);
    const s1 = await getSessionFromHeaders(new Headers({ cookie: sessionCookie(first.verified) }));
    sent = [];
    const second = await signInWithMagicLink(email);
    const s2 = await getSessionFromHeaders(new Headers({ cookie: sessionCookie(second.verified) }));
    expect(s2!.user.id).toBe(s1!.user.id);
    const orgs = await workspacesOf(s1!.user.id);
    expect(orgs).toHaveLength(1);
    expect(s2!.activeOrganizationId).toBe(orgs[0].id);
  });

  it("recreates a personal workspace on sign-in when the user has none", async () => {
    const email = uniqueEmail("orphan");
    const first = await signInWithMagicLink(email, "Orphan User");
    const s1 = await getSessionFromHeaders(new Headers({ cookie: sessionCookie(first.verified) }));
    await getDb().delete(member).where(eq(member.userId, s1!.user.id));
    expect(await workspacesOf(s1!.user.id)).toHaveLength(0);

    sent = [];
    const second = await signInWithMagicLink(email);
    const s2 = await getSessionFromHeaders(new Headers({ cookie: sessionCookie(second.verified) }));
    expect(s2!.activeOrganizationId).not.toBe("");
    const orgs = await workspacesOf(s1!.user.id);
    expect(orgs).toHaveLength(1);
    expect(orgs[0].role).toBe("owner");
    expect(orgs[0].name).toBe("Orphan User's workspace");
    expect(orgs[0].slug).toMatch(/^ws-[a-z0-9_-]{10}$/);
    expect(s2!.activeOrganizationId).toBe(orgs[0].id);
  });

  it("rejects a magic-link token used twice", async () => {
    const email = uniqueEmail("twice");
    const { link, verified } = await signInWithMagicLink(email);
    expect(verified.status).toBe(302);
    const again = await openLink(link);
    expect(again.status).toBe(302);
    const location = new URL(again.headers.get("location")!);
    expect(location.origin).toBe(BASE);
    expect(location.pathname).toBe("/sign-in/error");
    expect(sessionCookie(again)).toBe("");
  });

  it("sends links that expire after 10 minutes and land on /sign-in/error when invalid", async () => {
    const email = uniqueEmail("expiry");
    const before = Date.now();
    await requestLink({ email, callbackURL: "/projects" });
    const url = new URL(sent[0].url);
    const token = url.searchParams.get("token")!;
    const ctx = await auth.$context;
    const v = await ctx.internalAdapter.findVerificationValue(`magic-link:${token}`);
    const ttl = new Date(v!.expiresAt).getTime() - before;
    expect(ttl).toBeGreaterThan(595_000);
    expect(ttl).toBeLessThanOrEqual(601_000);

    const bogus = await openLink(`${BASE}/api/auth/magic-link/verify?token=nope&callbackURL=%2F`);
    expect(new URL(bogus.headers.get("location")!).pathname).toBe("/sign-in/error");
  });

  it.each(["https://evil.example/", "//evil.example/", "/\\evil.example"])(
    "refuses callbackURL %j (open redirect)",
    async (callbackURL) => {
      const res = await requestLink({ email: uniqueEmail("evil"), callbackURL });
      expect(res.status).toBe(403);
      expect(sent).toHaveLength(0);
    },
  );

  it("returns null without a session cookie", async () => {
    expect(await getSessionFromHeaders(new Headers())).toBeNull();
  });

  it("configures Google only when its credentials are set", async () => {
    const ctx = await auth.$context;
    expect(ctx.socialProviders.map((p) => p.id)).not.toContain("google");

    vi.stubEnv("GOOGLE_CLIENT_ID", "test-client-id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "test-client-secret");
    vi.resetModules();
    try {
      const fresh = await import("./auth");
      const freshCtx = await fresh.auth.$context;
      expect(freshCtx.socialProviders.map((p) => p.id)).toContain("google");
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it("the 6th magic-link request for one email within an hour is refused", async () => {
    const email = uniqueEmail("spam");
    const ip = { "x-forwarded-for": `10.1.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
    const send = (e: string, headers: Record<string, string> = ip) =>
      auth.handler(
        new Request(`${BASE}/api/auth/sign-in/magic-link`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE, ...headers },
          body: JSON.stringify({ email: e, callbackURL: "/projects" }),
        }),
      );
    for (let i = 0; i < 5; i++) expect((await send(email)).status).toBe(200);
    const res = await send(email.toUpperCase());
    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ message: "Too many sign-in emails. Try again later." });
    expect(sent.filter((s) => s.to === email)).toHaveLength(5);
    // Other emails are unaffected.
    expect((await send(uniqueEmail("ok"))).status).toBe(200);
  });

  it("the 21st magic-link request from one IP within an hour is refused", async () => {
    const headers = { "x-forwarded-for": `10.2.${Math.floor(Math.random() * 250)}.${Math.floor(Math.random() * 250)}` };
    const send = () =>
      auth.handler(
        new Request(`${BASE}/api/auth/sign-in/magic-link`, {
          method: "POST",
          headers: { "content-type": "application/json", origin: BASE, ...headers },
          body: JSON.stringify({ email: uniqueEmail("ip"), callbackURL: "/projects" }),
        }),
      );
    for (let i = 0; i < 20; i++) expect((await send()).status).toBe(200);
    expect((await send()).status).toBe(429);
  });
});
