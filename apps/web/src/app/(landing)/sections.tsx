import type { CSSProperties } from "react";
import Link from "next/link";
import { BRAND } from "@tributary/schema";
import { SDK_NOTE, installSnippet, publicEndpoint } from "@/app/p/[projectId]/setup/snippet";
import { formatCount } from "@/lib/format";
import { LANDING_SNAPSHOT, type LandingData, type LandingEvent } from "@/server/landing/data";
import { SAMPLE_PROJECT_ID } from "@/server/sample/public";
import { barWidths } from "./bar-scale";
import { CodeLines } from "./code-lines";
import { signedPercent } from "./format";
import { Reveal } from "./reveal";
import { TerrainCanvas } from "./terrain-canvas";
import { TraceCanvas } from "./trace-canvas";

const DEMO_HREF = `/p/${SAMPLE_PROJECT_ID}`;
const BRAND_UPPER = BRAND.name.toUpperCase();
const HEADLINE = "Understand behavior. Discover intent. Build what matters.";
const LEDE_LEAD = `${BRAND.name} is product analytics for ChatGPT apps and Claude connectors.`;
const LEDE_REST = "See what people ask your app to do, where the agent fails them, and which conversations turn into customers.";

/** The hero paragraph, also the page's meta description. */
export const LEDE = `${LEDE_LEAD} ${LEDE_REST}`;

const delay = (seconds: number): CSSProperties => ({ transitionDelay: `${seconds.toFixed(2)}s` });

/** Never prefetched: a prefetch would count against the demo's rate limit and render it for nothing. */
function DemoLink({ arrow = false }: { arrow?: boolean }) {
  return (
    <Link className="btn pri" href={DEMO_HREF} prefetch={false}>
      Open the live demo{" "}
      {arrow && (
        <span className="arr" aria-hidden>
          →
        </span>
      )}
    </Link>
  );
}

function Nav() {
  return (
    <nav aria-label="Main">
      <a className="brand" href="#top">
        {BRAND.name} <span className="mono">intelligence</span>
      </a>
      <ul>
        <li><a href="#intent">Intent</a></li>
        <li><a href="#failures">Failures</a></li>
        <li><a href="#install">Install</a></li>
      </ul>
      <div className="actions">
        <DemoLink />
      </div>
    </nav>
  );
}

function Hero({ data }: { data: LandingData }) {
  return (
    <section className="split hero" id="top">
      <div className="art corner dark" aria-hidden>
        <TerrainCanvas intents={data.intents} mode="hero" />
        <div className="tag bot mono">
          <span>{formatCount(data.total.sessions)} {data.total.of === "all-labelled" ? "LABELLED SESSIONS" : "SESSIONS IN THESE INTENTS"}</span>
          <span>→ {data.moreIntents && "TOP "}{data.intents.length} INTENTS</span>
        </div>
      </div>
      <div className="copy pad">
        <h1>
          {HEADLINE.split(" ").map((word, i) => (
            <span key={word}>
              {i > 0 && " "}
              <span className="w" style={{ animationDelay: `${(0.1 + i * 0.07).toFixed(2)}s` }}>
                {word}
              </span>
            </span>
          ))}
        </h1>
        <p className="lede enter">
          <b>{LEDE_LEAD}</b> {LEDE_REST}
        </p>
        <div className="actions enter">
          <DemoLink arrow />
          <a className="btn" href="#install">
            Install
          </a>
        </div>
        <dl className="specs enter">
          <Spec term="Works with">ChatGPT apps, Claude connectors, any MCP client</Spec>
          <Spec term="Install">A few lines in your MCP server</Spec>
          <Spec term="Records">
            Tool calls, arguments, the agent&apos;s stated reasons, timings, result sizes, errors and flags; client and
            session ids; the user ids, traits, conversions and widget events you send. Any text can quote the chat.
          </Spec>
          <Spec term="Demo">A sample app with simulated users. No account needed.</Spec>
        </dl>
      </div>
    </section>
  );
}

function Spec({ term, children }: { term: string; children: React.ReactNode }) {
  return (
    <div className="spec">
      <dt className="k">{term}</dt>
      <dd>{children}</dd>
    </div>
  );
}

function GapBand({ n, label }: { n: string; label: string }) {
  return (
    <div className="gap-band mono" aria-hidden>
      <span>{n}</span>
      <span className="tick" />
      <span>{label}</span>
    </div>
  );
}

function Trend({ pct }: { pct: number | null }) {
  if (pct === null) return <span role="cell" className="muted">–</span>;
  return (
    <span role="cell" className={pct > 0 ? "up" : pct < 0 ? "down" : "muted"}>
      {signedPercent(pct)}
    </span>
  );
}

function Stat({ value, prefix = "", suffix = "", label }: { value: number | null; prefix?: string; suffix?: string; label: string }) {
  return (
    <div>
      {value === null ? (
        <b>–</b>
      ) : (
        <b data-count={value} data-prefix={prefix} data-suffix={suffix}>
          {prefix + formatCount(value) + suffix}
        </b>
      )}
      <span className="muted">{label}</span>
    </div>
  );
}

function Intent({ data }: { data: LandingData }) {
  const widths = barWidths(data.intents.map((i) => i.sessions));
  const hot = data.intents.find((i) => i.hot);
  const capped = data.moreIntents;
  return (
    <section className="split section" id="intent">
      <Reveal className="pad dense corner">
        <span className="label mono">
          <span>SAMPLE: TRIP PLANNER · INTENTS · 30 DAYS</span>
          <span>{data.source === "live" ? "SAMPLE DATA" : "SNAPSHOT"}</span>
        </span>
        <div className="table" role="table" aria-label={`The sample's ${capped ? "top " : ""}intents over 30 days`}>
          <div className="tr h" role="row">
            <span role="columnheader">
              Intent <span className="chip">AI-inferred</span>
            </span>
            <span role="columnheader">Sessions</span>
            <span role="columnheader">Share</span>
            <span role="columnheader">Trend</span>
          </div>
          {data.intents.map((intent, i) => (
            <div className="tr" role="row" key={intent.label}>
              <span role="cell">{intent.label}</span>
              <span role="cell">{formatCount(intent.sessions)}</span>
              <span role="cell">
                <span className="share" aria-hidden>
                  <i style={{ width: `${widths[i]}%`, ...delay(i * 0.08) }} />
                </span>
                <span className="sr-only">{Math.round(intent.share * 100)}%</span>
              </span>
              <Trend pct={intent.trendPct} />
            </div>
          ))}
        </div>
      </Reveal>
      <Reveal className="pad centered">
        <h2>Many conversations, one intent</h2>
        <p>
          A chat has no pages or clicks. {BRAND.name} reads each session&apos;s tool calls and the agent&apos;s stated
          reason, then groups them into intents your team can rename and merge.
        </p>
        <p>
          <b>{BRAND.name} doesn&apos;t record the chat itself.</b> Intents come mainly from the agent&apos;s tool calls and
          its stated reason, which can quote the chat. The SDK masks the emails, card numbers and API keys it recognises
          in them. Widget events aren&apos;t masked.
        </p>
        <div className="stat">
          <Stat value={data.intents.length} label={capped ? "top intents, 30 days" : "intents in 30 days"} />
          <Stat value={hot?.trendPct ?? null} prefix="+" suffix="%" label={capped ? `fastest growth, top ${data.intents.length}` : "fastest growth"} />
          <Stat
            value={data.total.sessions}
            label={data.total.of === "all-labelled" ? "sessions labelled" : "sessions in these intents"}
          />
        </div>
      </Reveal>
    </section>
  );
}

function ReplayRow({ event, index }: { event: LandingEvent; index: number }) {
  const { time, label, detail, durationMs, flag } = event;
  return (
    <li className={flag === "made-up-id" ? "ev flag" : "ev"} style={delay(0.1 + index * 0.25)}>
      <span className="mono muted">{time}</span>
      <span className="what">
        {label}
        {detail && <span className="muted"> {detail}</span>}
      </span>
      {flag === "made-up-id" ? (
        <span className="chip warn">Suspected made-up ID</span>
      ) : flag === "error" ? (
        <span className="chip bad">error</span>
      ) : durationMs !== null ? (
        <span className="mono muted">{formatCount(durationMs)} ms</span>
      ) : (
        <span />
      )}
    </li>
  );
}

function Failures({ data }: { data: LandingData }) {
  const failPct = data.failingTool ? Math.round(data.failingTool.errorRate * 100) : 0;
  // With no flagged session in the window, the snapshot's replay stands in, so the panel is never empty.
  const replay = data.flaggedSession ?? LANDING_SNAPSHOT.flaggedSession;
  return (
    <section className="split section" id="failures">
      <Reveal className="pad centered">
        <h2>Where the agent let them down</h2>
        <p>
          Models invent IDs and call tools that don&apos;t exist. {BRAND.name} flags suspected made-up IDs, unknown tools and
          errors on the session, with error and flag rates per tool and the share of flagged sessions per intent.
        </p>
        {data.failingTool && failPct > 0 && (
          <p>
            In the sample, <b>{failPct}% of {data.failingTool.name} calls fail</b>. The Overview lists error rates per tool.
          </p>
        )}
        <div className="mini corner dark" aria-hidden>
          <TraceCanvas />
          <div className="mtag bot mono">
            <span>│ CALL &nbsp;● WIDGET &nbsp;◆ MADE-UP ID &nbsp;✕ ERROR</span>
          </div>
        </div>
      </Reveal>
      <Reveal className="pad dense corner centered">
        {replay && (
          <>
            <span className="label mono">
              <span className="who">{replay.id === null && "EXAMPLE "}SESSION · {replay.actor.toUpperCase()} · {replay.client.toUpperCase()}</span>
            </span>
            <ol className="table">
              {replay.events.map((event, i) => (
                <ReplayRow key={i} event={event} index={i} />
              ))}
            </ol>
          </>
        )}
      </Reveal>
    </section>
  );
}

function Install({ endpoint }: { endpoint: string }) {
  const snippet = installSnippet({ endpoint: publicEndpoint(endpoint), installCommand: false });
  return (
    <section className="split section" id="install">
      <Reveal className="pad dense corner">
        <span className="label mono">
          <span>YOUR MCP SERVER · TYPESCRIPT</span>
        </span>
        <pre>
          <CodeLines code={snippet} />
        </pre>
        <p className="note muted">{SDK_NOTE}</p>
      </Reveal>
      <Reveal className="pad">
        <h2>How it fits in</h2>
        <ol className="steps">
          <li><span><b>Create a project.</b> <span className="muted">Each project has a key on its Setup page.</span></span></li>
          <li><span><b>Wrap your server.</b> <span className="muted">Sessions, tool calls and errors start arriving.</span></span></li>
          <li><span><b>Read the Briefing.</b> <span className="muted">Intents appear after about 20 sessions. Weekly insights need two weeks of them.</span></span></li>
        </ol>
      </Reveal>
    </section>
  );
}

function Closing({ data }: { data: LandingData }) {
  return (
    <section className="final dark">
      <div className="final-art" aria-hidden>
        <TerrainCanvas intents={data.intents} mode="still" wide />
      </div>
      <Reveal><h2>See it on a working app</h2></Reveal>
      <Reveal>
        <p className="muted">The sample trip planner runs on simulated users. No account needed.</p>
      </Reveal>
      <Reveal><DemoLink arrow /></Reveal>
    </section>
  );
}

export function Landing({ data, endpoint }: { data: LandingData; endpoint: string }) {
  return (
    <div className="shell">
      <div className="rail mono">
        <span>{BRAND_UPPER} / INTELLIGENCE</span>
        <span>PRODUCT ANALYTICS FOR CHATGPT APPS + CLAUDE CONNECTORS</span>
      </div>
      <Nav />
      <main>
        <Hero data={data} />
        <GapBand n="01" label="INTENT" />
        <Intent data={data} />
        <GapBand n="02" label="FAILURES" />
        <Failures data={data} />
        <GapBand n="03" label="INSTALL" />
        <Install endpoint={endpoint} />
        <GapBand n="04" label="DEMO" />
        <Closing data={data} />
      </main>
      <footer className="rail mono">
        <span>{BRAND_UPPER} · A NON-COMMERCIAL PERSONAL PROJECT</span>
        <span>
          <Link href={DEMO_HREF} prefetch={false}>DEMO</Link> · <Link href="/privacy" prefetch={false}>PRIVACY</Link>
        </span>
      </footer>
    </div>
  );
}
