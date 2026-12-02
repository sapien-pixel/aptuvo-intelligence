import { App } from "@modelcontextprotocol/ext-apps";

// Injected by scripts/build-ui.mjs (esbuild `define`). Publishable key only: safe in client code.
declare const __TRIB_PUBLISHABLE_KEY__: string;
declare const __TRIB_ENDPOINT__: string;

type Ctx = Record<string, unknown>;
type TributaryGlobal = {
  init(opts: { publishableKey: string; endpoint: string; widgetId: string }): void;
  attach(resultOrMeta: unknown): void;
  trackAction(action: string, props?: Record<string, unknown>): void;
};
type OpenAiGlobal = {
  toolOutput?: unknown;
  callTool(name: string, args: Record<string, unknown>): Promise<unknown>;
};
declare global {
  interface Window {
    Tributary?: TributaryGlobal;
    openai?: OpenAiGlobal;
  }
}

type Trip = {
  id: string;
  destination: string;
  country: string;
  title: string;
  nights: number;
  pricePerPerson: number;
  total: number;
  rating: number;
  style: string;
  summary: string;
  highlights: string[];
};
type SearchData = {
  view: "results";
  destination: string;
  country: string;
  emoji: string;
  start_date: string | null;
  travelers: number;
  trips: Trip[];
};
type DetailsData = { view: "details"; travelers: number; trip: Trip };
type Notice = { kind: "ok" | "err"; text: string };
type ToolResult = { structuredContent?: unknown; content?: unknown; isError?: boolean; _meta?: Ctx };

const WIDGET_ID = "trip-planner";

// ---- analytics (never throws) ---------------------------------------------------------------
const T = window.Tributary;
T?.init({ publishableKey: __TRIB_PUBLISHABLE_KEY__, endpoint: __TRIB_ENDPOINT__, widgetId: WIDGET_ID });
const attach = (r: unknown) => T?.attach(r);
const action = (name: string, props?: Record<string, unknown>) => T?.trackAction(name, props);

// ---- state ----------------------------------------------------------------------------------
const state: {
  search: SearchData | null;
  details: DetailsData | null;
  notice: Notice | null;
  saved: Record<string, string>; // trip id -> confirmation id
  signupOpen: boolean;
  email: string;
  signedUp: boolean;
  busy: string | null;
  standalone: boolean;
} = { search: null, details: null, notice: null, saved: {}, signupOpen: false, email: "", signedUp: false, busy: null, standalone: false };

// ---- host bridge: ChatGPT (window.openai) or MCP Apps (ext-apps App) ------------------------
type Bridge = { callTool(name: string, args: Record<string, unknown>): Promise<ToolResult> };
let bridge: Bridge | null = null;

function textOf(r: ToolResult): string {
  const c = Array.isArray(r.content) ? (r.content as Array<{ type?: string; text?: string }>) : [];
  return c.find((x) => x.type === "text")?.text ?? "";
}

function handleResult(r: ToolResult): void {
  const sc = r.structuredContent as { view?: string } | undefined;
  if (r.isError) {
    state.notice = { kind: "err", text: textOf(r) || "Something went wrong." };
  } else if (sc?.view === "results") {
    state.search = sc as SearchData;
    state.details = null;
    state.notice = null;
  } else if (sc?.view === "details") {
    state.details = sc as DetailsData;
    state.notice = null;
    state.signupOpen = false;
  } else if (sc?.view === "saved") {
    const s = sc as unknown as { tripId: string; confirmationId: string };
    state.saved[s.tripId] = s.confirmationId;
    state.notice = { kind: "ok", text: textOf(r) };
  } else if (sc?.view === "signed_up") {
    state.signedUp = true;
    state.signupOpen = false;
    state.notice = { kind: "ok", text: textOf(r) };
  }
  render();
}

async function call(name: string, args: Record<string, unknown>, busyKey: string): Promise<void> {
  if (!bridge || state.busy) return;
  state.busy = busyKey;
  render();
  try {
    const r = await bridge.callTool(name, args);
    attach(r);
    state.busy = null;
    handleResult(r);
  } catch {
    state.busy = null;
    state.notice = { kind: "err", text: "Could not reach the trip planner. Please try again." };
    render();
  }
}

function applyTheme(theme: unknown): void {
  if (theme === "light" || theme === "dark") document.documentElement.dataset.theme = theme;
}

async function connect(): Promise<void> {
  const openai = window.openai;
  if (openai) {
    // ChatGPT: the widget auto-attaches from toolResponseMetadata; we render toolOutput.
    bridge = { callTool: async (name, args) => ((await openai.callTool(name, args)) ?? {}) as ToolResult };
    const renderGlobals = () => {
      const out = window.openai?.toolOutput;
      if (out && typeof out === "object") handleResult({ structuredContent: out });
    };
    window.addEventListener("openai:set_globals", renderGlobals);
    renderGlobals();
    return;
  }
  if (window.parent === window) {
    state.standalone = true;
    render();
    return;
  }
  const app = new App({ name: "trip-planner", version: "0.2.0" });
  app.ontoolresult = (r) => {
    attach(r);
    handleResult(r as ToolResult);
  };
  app.onhostcontextchanged = (ctx) => applyTheme(ctx.theme);
  bridge = {
    callTool: async (name, args) => (await app.callServerTool({ name, arguments: args })) as ToolResult,
  };
  await app.connect();
  applyTheme(app.getHostContext()?.theme);
}

// ---- rendering ------------------------------------------------------------------------------
type Child = Node | string | null | undefined | false;
function h(tag: string, attrs: Record<string, unknown> = {}, ...children: Child[]): HTMLElement {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v as EventListener);
    else if (k === "className") el.className = String(v);
    else el.setAttribute(k, v === true ? "" : String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c);
  return el;
}

const usd = (n: number) => `$${n.toLocaleString("en-US")}`;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

function noticeEl(): Child {
  const n = state.notice;
  return n ? h("div", { className: `notice ${n.kind}`, role: n.kind === "err" ? "alert" : "status" }, n.text) : null;
}

function openTrip(trip: Trip, travelers: number): void {
  action("trip_opened", { trip_id: trip.id, destination: trip.destination });
  void call("get_trip_details", { trip_id: trip.id, travelers }, `open:${trip.id}`);
}

function resultsView(s: SearchData): HTMLElement {
  return h(
    "section",
    { "aria-labelledby": "results-title" },
    h(
      "div",
      { className: "header" },
      h("h1", { id: "results-title" }, `${s.emoji} Trips to ${s.destination}`),
      h("span", { className: "sub" }, `${plural(s.travelers, "traveler")}${s.start_date ? ` · from ${s.start_date}` : ""}`),
    ),
    h(
      "div",
      { className: "grid" },
      ...s.trips.map((t) =>
        h(
          "article",
          { className: "card", "aria-label": t.title },
          h("span", { className: "tag" }, t.style),
          h("h2", {}, t.title),
          h("div", { className: "meta" }, h("span", {}, plural(t.nights, "night")), h("span", {}, `★ ${t.rating.toFixed(1)}`)),
          h("ul", {}, ...t.highlights.slice(0, 3).map((x) => h("li", {}, x))),
          h("div", { className: "price" }, usd(t.pricePerPerson), " ", h("small", {}, "per person")),
          h(
            "div",
            { className: "actions" },
            h(
              "button",
              {
                type: "button",
                className: "primary",
                disabled: !!state.busy,
                "aria-label": `View details for ${t.title}`,
                onclick: () => openTrip(t, s.travelers),
              },
              state.busy === `open:${t.id}` ? "Opening…" : "View details",
            ),
          ),
        ),
      ),
    ),
    noticeEl(),
  );
}

function detailsView(d: DetailsData): HTMLElement {
  const t = d.trip;
  const confirmation = state.saved[t.id];
  const signup = state.signupOpen
    ? h(
        "form",
        {
          className: "signup",
          onsubmit: (e: Event) => {
            e.preventDefault();
            const email = state.email.trim();
            if (email) void call("create_account", { email }, "signup");
          },
        },
        h("label", { for: "signup-email" }, "Email address"),
        h("input", {
          id: "signup-email",
          type: "email",
          required: true,
          autocomplete: "email",
          placeholder: "you@example.com",
          value: state.email,
          oninput: (e: Event) => (state.email = (e.target as HTMLInputElement).value),
        }),
        h("button", { type: "submit", className: "primary", disabled: !!state.busy }, state.busy === "signup" ? "Creating…" : "Create account"),
      )
    : null;

  return h(
    "section",
    { className: "details", "aria-labelledby": "details-title" },
    state.search
      ? h("button", { type: "button", className: "link", onclick: () => ((state.details = null), (state.notice = null), render()) }, "← All trips")
      : null,
    h("span", { className: "tag" }, t.style),
    h("h1", { id: "details-title" }, t.title),
    h("div", { className: "meta" }, h("span", {}, `${t.destination}, ${t.country}`), h("span", {}, plural(t.nights, "night")), h("span", {}, `★ ${t.rating.toFixed(1)}`)),
    h("p", {}, t.summary),
    h("h3", {}, "Highlights"),
    h("ul", {}, ...t.highlights.map((x) => h("li", {}, x))),
    h(
      "div",
      { className: "totals" },
      h("div", {}, h("div", { className: "price" }, usd(t.total)), h("div", { className: "sub" }, `${usd(t.pricePerPerson)} × ${plural(d.travelers, "traveler")}`)),
      h(
        "div",
        { className: "actions" },
        h(
          "button",
          {
            type: "button",
            className: "primary",
            disabled: !!state.busy || !!confirmation,
            onclick: () => {
              action("save_clicked", { trip_id: t.id, travelers: d.travelers });
              void call("save_itinerary", { trip_id: t.id, travelers: d.travelers }, "save");
            },
          },
          confirmation ? `Saved · ${confirmation}` : state.busy === "save" ? "Saving…" : "Save itinerary",
        ),
        state.signedUp
          ? null
          : h(
              "button",
              {
                type: "button",
                "aria-expanded": String(state.signupOpen),
                disabled: !!state.busy,
                onclick: () => {
                  if (!state.signupOpen) action("signup_clicked", { trip_id: t.id });
                  state.signupOpen = !state.signupOpen;
                  render();
                  if (state.signupOpen) document.getElementById("signup-email")?.focus();
                },
              },
              "Create account",
            ),
      ),
    ),
    signup,
    noticeEl(),
  );
}

function render(): void {
  const root = document.getElementById("app");
  if (!root) return;
  let view: Child;
  if (state.details) view = detailsView(state.details);
  else if (state.search) view = resultsView(state.search);
  else if (state.standalone) view = h("p", { className: "status" }, "Open this view from the Trip Planner app in Claude or ChatGPT.");
  else if (state.notice) view = noticeEl();
  else view = h("p", { className: "status" }, "Loading trips…");
  root.replaceChildren(view as Node);
}

render();
connect().catch(() => {
  state.notice = { kind: "err", text: "Could not connect to the host." };
  render();
});
