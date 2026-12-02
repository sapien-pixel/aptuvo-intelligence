import type { Metadata } from "next";
import { Inter } from "next/font/google";
import { BRAND } from "@tributary/schema";
import { WebAnalytics } from "@/components/web-analytics";
import { publicOrigin } from "@/lib/public-origin";
import { env } from "@/server/env";
import { Toaster } from "@/components/ui/sonner";
import { THEME_INIT_SCRIPT } from "@/lib/theme";
import "./globals.css";

const inter = Inter({
  variable: "--font-inter",
  subsets: ["latin"],
});

// Resolves relative OG image URLs to the public origin. From config, not request headers, so
// the layout stays static. Unset when the configured URL is not public (see publicOrigin).
const base = publicOrigin(env().BETTER_AUTH_URL);
export const metadata: Metadata = {
  ...(base && { metadataBase: base }),
  title: BRAND.name,
  description: "Product analytics for ChatGPT apps and Claude connectors",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      suppressHydrationWarning
      className={`${inter.variable} dark h-full antialiased`}
    >
      <head>
        <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
      </head>
      <body className="min-h-full flex flex-col bg-bg text-text">{children}
        <Toaster />
        <WebAnalytics />
      </body>
    </html>
  );
}
