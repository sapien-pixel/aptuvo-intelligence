import type { Metadata } from "next";
import { JetBrains_Mono } from "next/font/google";
import { BRAND } from "@tributary/schema";
import { publicOrigin } from "@/lib/public-origin";
import { env } from "@/server/env";
import { getLandingData } from "@/server/landing/data";
import { Landing, LEDE } from "./(landing)/sections";
import "./(landing)/landing.css";

// Loads and preloads the font; landing.css names the family with its own fallbacks.
const mono = JetBrains_Mono({
  variable: "--font-jetbrains",
  subsets: ["latin"],
});

const title = `${BRAND.name} Intelligence · Analytics for ChatGPT apps and Claude connectors`;

// The image needs an absolute public URL (layout's metadataBase). Without one, publish none
// rather than a localhost address.
const hasOgBase = publicOrigin(env().BETTER_AUTH_URL) !== null;

export const metadata: Metadata = {
  title,
  description: LEDE,
  openGraph: { type: "website", siteName: BRAND.name, title, description: LEDE, ...(hasOgBase && { images: ["/og.png"] }) },
  twitter: { card: hasOgBase ? "summary_large_image" : "summary" },
};

export default async function Home() {
  const data = await getLandingData();
  return (
    <div className={`lp ${mono.variable}`}>
      <Landing data={data} endpoint={env().BETTER_AUTH_URL} />
    </div>
  );
}
