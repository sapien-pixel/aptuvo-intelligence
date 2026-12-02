import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LANDING_SNAPSHOT, type LandingData } from "@/server/landing/data";
import { installSnippet } from "../p/[projectId]/setup/snippet";
import { Landing } from "./sections";

const render = (data: LandingData) => renderToStaticMarkup(<Landing data={data} endpoint="https://app.example.com" />);

const live = (o: Partial<LandingData> = {}): LandingData => ({
  moreIntents: true,
  total: { of: "all-labelled", sessions: 1234 },
  intents: [
    { label: "Plan a trip", sessions: 400, share: 400 / 1234, trendPct: -12, hot: false },
    { label: "Split a bill", sessions: 100, share: 100 / 1234, trendPct: 61, hot: true },
    { label: "Find a visa rule", sessions: 50, share: 50 / 1234, trendPct: null, hot: false },
  ],
  failingTool: { name: "get_visa", errorRate: 0.236 },
  flaggedSession: {
    id: "ses_1",
    actor: "anon_77aa",
    client: "ChatGPT",
    events: [
      { time: "09:00:01", label: "get_visa", detail: null, durationMs: 1204, flag: null },
      { time: "09:00:02", label: "get_visa", detail: "visa_1", durationMs: null, flag: "made-up-id" },
    ],
  },
  source: "live",
  ...o,
});

describe("Landing", () => {
  it("shows live numbers, with bars scaled to the top intent", () => {
    const html = render(live());
    expect(html).toContain("1,234 LABELLED SESSIONS");
    expect(html).toContain("→ TOP 3 INTENTS");
    expect(html).toContain("SAMPLE DATA");
    expect([...html.matchAll(/width:([\d.]+)%/g)].map((m) => Number(m[1]))).toEqual([100, 25, 12.5]);
    expect(html).toContain("−12%");
    expect(html).toMatch(/data-count="61"[^>]*>\+61%</);
    expect(html).toContain("24% of get_visa calls fail");
    expect(html).toContain("SESSION · ANON_77AA · CHATGPT");
    expect(html).not.toContain("EXAMPLE SESSION");
    expect(html).toContain("1,204 ms");
    expect(html).not.toContain("ANON_BE09");
  });

  it("falls back to the snapshot's replay, and drops what has no data", () => {
    const html = render(
      live({ flaggedSession: null, failingTool: null, intents: live().intents.map((i) => ({ ...i, hot: false })) }),
    );
    expect(html).toContain("EXAMPLE SESSION · ANON_BE09 · CLAUDE");
    expect(html).not.toContain("calls fail");
    expect(html).not.toContain("null");
    expect(html).toContain("<b>–</b>");
  });

  it("never calls the snapshot live", () => {
    const html = render(LANDING_SNAPSHOT);
    expect(html).toContain("692 SESSIONS IN THESE INTENTS");
    expect(html).toContain("→ TOP 7 INTENTS");
    expect(html).not.toContain("SAMPLE DATA");
  });

  it("renders readable without JavaScript: no block starts hidden", () => {
    expect(render(LANDING_SNAPSHOT)).not.toContain('data-reveal="hidden"');
  });

  it("has no sign-in or company wording, and links only the sample demo and privacy", () => {
    const html = render(LANDING_SNAPSHOT);
    expect(html).not.toMatch(/sign[- ]?(in|up)|labs/i);
    const hrefs = new Set([...html.matchAll(/href="([^"]+)"/g)].map((m) => m[1]));
    expect([...hrefs].sort()).toEqual(["#failures", "#install", "#intent", "#top", "/p/prj_sample", "/privacy"]);
  });

  it("says \"top\" only when more intents exist than are listed", () => {
    const all = render(live({ moreIntents: false }));
    expect(all).toContain("→ 3 INTENTS");
    expect(all).toContain("intents in 30 days");
    const capped = render(live());
    expect(capped).toContain("top intents, 30 days");
    expect(capped).toContain("fastest growth, top 3");
  });

  it("shows the real wiring but no install command or copy button, and says the SDK is not out yet", () => {
    const html = render(LANDING_SNAPSHOT);
    const text = html.replace(/<[^>]+>/g, "").replaceAll("&quot;", '"').replaceAll("&#x27;", "'");
    for (const line of installSnippet({ endpoint: "https://app.example.com", installCommand: false }).split("\n").filter(Boolean))
      expect(text).toContain(line);
    expect(text).toContain("The SDK isn't on npm yet.");
    expect(text).not.toMatch(/three lines|@aptuvo\/sdk|pnpm|npm (i|install)\b/i);
    expect(html).not.toContain("<button");
  });

  it("never publishes a localhost endpoint", () => {
    const html = renderToStaticMarkup(<Landing data={LANDING_SNAPSHOT} endpoint="http://localhost:3000" />);
    expect(html).not.toContain("localhost");
    expect(html).toContain("https://your-aptuvo-endpoint");
  });

  it.each([
    ["snapshot", LANDING_SNAPSHOT],
    ["live", live()],
  ])("makes no claim the product does not back (%s)", (_, data) => {
    const text = render(data).replace(/<[^>]+>/g, "\n").replaceAll("&#x27;", "'");
    expect(text).not.toMatch(
      /private text|never the user|never receives|give up quietly|flags each|real app|every day|updated hourly|\blive tool calls|\d+ flagged|flags made-up|see it here|887/i,
    );
  });
});
