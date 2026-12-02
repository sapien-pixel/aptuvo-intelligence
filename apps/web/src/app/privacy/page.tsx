import type { Metadata } from "next";
import Link from "next/link";
import { BRAND } from "@tributary/schema";

export const metadata: Metadata = {
  title: `Privacy · ${BRAND.name}`,
  description: `What ${BRAND.name} collects when you visit, and what it does with it.`,
};

// Every statement below is checked against the code or Vercel's published docs for Web
// Analytics (vercel.com/docs/analytics/privacy-policy). Change the code, change this page.
//
// TODO(contact): add a contact line here once there is a privacy contact address. Until
// then the page names none: no placeholder or example address on a public page.

const SECTIONS: { title: string; body: string[] }[] = [
  {
    title: "Page views",
    body: [
      `${BRAND.name} counts page views with Vercel Web Analytics. Vercel says it records page views anonymously, identifies visitors by a hash made from the incoming request instead of using third-party cookies, and discards a visitor session after 24 hours.`,
      "Vercel lists what a page view can include: the time, the page address and its route, the query string, the referrer, an approximate location, the device type, the operating system, the browser and the version of the analytics script.",
      `Before a page view is sent, ${BRAND.name} removes the query string. It sends nothing at all for project pages other than the public demo, so private project addresses are not sent to Vercel Web Analytics.`,
    ],
  },
  {
    title: "Hosting",
    body: [
      `${BRAND.name} runs on Vercel. Vercel keeps runtime logs for the site; according to its documentation, how long depends on the plan. The details it lists for a request include the address requested, any search parameters, the time and the browser user agent.`,
    ],
  },
  {
    title: "The public demo",
    body: [
      "The demo is a sample app with simulated users. Its sessions and numbers are not real people.",
      "To stop one network flooding the demo, a rate limiter uses your IP address as a key. It counts requests for the demo's pages, signed in or not, including the ones your browser makes ahead of a click; requests that are refused or redirected before reaching a demo page's normal address, and requests for other project pages, are not counted. When Upstash, a hosted Redis service, is configured, the key is kept there and Upstash drops it within about two minutes; a key that goes over the limit is also held in server memory until it is used again after the limit resets, or the server restarts. Otherwise the key is kept in server memory until the server restarts or the list of tracked keys fills up and older ones are dropped.",
    ],
  },
  {
    title: "Theme choice",
    body: [
      `If you switch between light and dark, ${BRAND.name} saves your choice in a first-party cookie named theme, which lasts one year. Nothing sets it until you switch.`,
    ],
  },
  {
    title: "Signing in",
    body: [
      "Signing in sets a first-party cookie that keeps you signed in. It lasts 7 days and can be renewed. The database keeps your name and email address, the workspace created for you (named after your name or email address), and a record for each sign-in session that includes the IP address and browser user agent it came from.",
      "If you sign in with Google, the database also keeps Google's identifier for your account, and can keep the tokens Google returns. If your account was created that way, a link to your Google profile picture can be kept too. A temporary cookie is set while you are at Google.",
      "If you ask for a sign-in email, it goes out through Resend. The database keeps the link's token with the email address until the link is used; unused links expire after 10 minutes and are deleted at a later cleanup.",
      "To limit sign-in emails, the rate limiter uses the email address you enter (lowercased) and your IP address as keys. When Upstash is configured, the keys are kept there and Upstash drops each one within about two hours; a key that goes over the limit is also held in server memory until it is used again after the limit resets, or the server restarts. Otherwise they are kept in server memory until the server restarts or the list of tracked keys fills up and older ones are dropped. The sign-in library also counts sign-in requests by IP address in server memory.",
    ],
  },
];

export default function PrivacyPage() {
  return (
    <main className="mx-auto w-full max-w-2xl px-6 py-16 sm:py-24">
      <Link
        href="/"
        className="text-sm text-text-muted underline-offset-4 hover:text-text hover:underline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-accent"
      >
        ← {BRAND.name}
      </Link>
      <h1 className="mt-8 text-3xl font-semibold tracking-tight">Privacy</h1>
      <p className="mt-3 text-text-muted">What {BRAND.name} collects when you visit, and what it does with it.</p>
      {SECTIONS.map((s) => (
        <section key={s.title} className="mt-10">
          <h2 className="text-lg font-medium">{s.title}</h2>
          {s.body.map((p) => (
            <p key={p} className="mt-3 leading-relaxed text-text-muted">
              {p}
            </p>
          ))}
        </section>
      ))}
    </main>
  );
}
