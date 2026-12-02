# @tributary/widget

Tiny script that reports `widget_view` and `widget_action` events from UI rendered inside ChatGPT Apps and MCP Apps hosts (e.g. Claude), tied to the server-side session via the `tributary/ctx` block the Aptuvo SDK adds to tool results.

## Install

The widget isn't on npm yet; don't install it from a registry. Use it from this repo's workspace (add `"@tributary/widget": "workspace:*"` to a workspace package's `package.json`, run `pnpm i`, then `pnpm --filter @tributary/widget build`), or load `dist/widget.iife.js` with a script tag; it exposes `window.Tributary`.

```ts
import { init, attach, trackAction } from "@tributary/widget";

init({ publishableKey: "trib_pub_...", endpoint: "https://api.example.com", widgetId: "checkout" });
```

Use a **publishable** key (`trib_pub_...`) only. It is safe to ship in client code; never put a secret key in a widget.

## Allow the ingest origin (CSP)

Hosts sandbox the UI with a Content Security Policy, so the widget's requests are blocked unless the UI resource declares the ingest origin (the scheme and host of `endpoint`, e.g. `https://api.example.com`) as a connect domain. In the `_meta` of the UI resource your server returns:

- MCP Apps hosts (Claude): `_meta.ui.csp.connectDomains`
- ChatGPT: `_meta["openai/widgetCSP"].connect_domains`

```ts
_meta: {
  ui: { csp: { connectDomains: ["https://api.example.com"] } },
  "openai/widgetCSP": { connect_domains: ["https://api.example.com"], resource_domains: [] },
},
```

The endpoint must be `https`; hosts block `http` requests from the UI.

## ChatGPT

Nothing more to do: when `window.openai` exists, the context is attached automatically from `window.openai.toolResponseMetadata`, and again on every `openai:set_globals` event.

## MCP Apps (Claude)

```ts
app.ontoolresult = (result) => Tributary.attach(result);
```

`attach` accepts a whole tool result or a bare `_meta` object. A `widget_view` is sent once per distinct session and user.

## Actions

```ts
Tributary.trackAction("add_to_cart", { sku: "A1" });
```

Sent as `widget_action` using the most recently attached context. Nothing is sent until a context is attached. No public function throws, and network errors are ignored.
