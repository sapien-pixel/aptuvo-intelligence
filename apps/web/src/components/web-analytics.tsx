"use client";

import { Analytics, type BeforeSendEvent } from "@vercel/analytics/next";
import { filterAnalyticsUrl } from "@/lib/analytics-filter";

// A function prop cannot cross from the server root layout, so this client wrapper owns it.
// Module-level: a stable reference, so the package registers it once.
function beforeSend(event: BeforeSendEvent): BeforeSendEvent | null {
  const url = filterAnalyticsUrl(event.url);
  return url ? { ...event, url } : null;
}

export function WebAnalytics() {
  return <Analytics beforeSend={beforeSend} />;
}
