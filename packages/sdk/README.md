# @tributary/sdk

Server-side SDK for [Aptuvo](../../README.md). It wraps the transport of an MCP server, records sessions and tool calls, and sends them in batches to the ingest endpoint (`POST {endpoint}/v1/events`). Failures in the SDK never throw into your server.

## Install

The SDK isn't on npm yet; don't install it from a registry. Use it from this repo's workspace: add `"@tributary/sdk": "workspace:*"` to the `package.json` of a workspace package (as `tools/traffic-sim` does), run `pnpm i`, then `pnpm --filter @tributary/sdk build`. Your MCP server library (`@modelcontextprotocol/sdk` or `@modelcontextprotocol/server`) is a peer dependency you install yourself.

Requires Node >= 20 and either `@modelcontextprotocol/sdk` ^1.32.0 (MCP SDK v1) or `@modelcontextprotocol/server` ^2.4.0 (MCP SDK v2). Both are optional peer dependencies; `track()` accepts either `McpServer`.

## Quick start

Call `track()` before `server.connect()`. It patches `connect` on that server, so a server connected earlier is not observed.

```ts
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { track } from "@tributary/sdk";

const server = new McpServer({ name: "my-app", version: "1.0.0" });

const tracker = track(server, {
  projectKey: process.env.APTUVO_KEY!,
  endpoint: "https://your-aptuvo-endpoint",
});

await server.connect(new StdioServerTransport());
```

`projectKey` is the `trib_pk_...` key shown once when you create a project. `endpoint` is the base URL of your Aptuvo deployment (a trailing slash is ignored).

## Options

`track(server, options)` returns a `Tracker`. Calling it again for the same `McpServer` instance returns the existing tracker.

| Option | Type | Default | Description |
| --- | --- | --- | --- |
| `projectKey` | `string` | required | Project key, sent as `Authorization: Bearer <key>`. |
| `endpoint` | `string` | required | Base URL of the ingest host. Events go to `<endpoint>/v1/events`. |
| `identify` | `(ctx) => { userId, traits? } \| null` (may be async) | none | Resolves a user for the session. See [Identifying users](#identifying-users). |
| `redact` | `(event) => event \| null` | none | Runs after the default redaction. Return `null` to drop the event. See [Privacy](#privacy). |
| `injectIntentParam` | `boolean` | `false` | Adds an optional `intent` string argument to every tool in `tools/list`, and strips it from the call before your handler sees it. Tools that declare their own `intent` argument are left alone. |
| `correlation` | `boolean` | `true` | Adds `_meta["tributary/ctx"] = { v: 1, sid, anon, uid, client }` to every `tools/call` result (including `isError` results), merged with any existing `_meta`, so a widget can tie its events to the session. `sid` is the hashed session ID, never the raw one; `uid` is `null` until `identify` has resolved. |
| `synthetic` | `boolean` | `false` | Marks every event as synthetic (`is_synthetic`), for tests and smoke checks. |
| `fetch` | `typeof fetch` | `globalThis.fetch` | Custom fetch implementation. |
| `onError` | `(err: unknown) => void` | none | Called for network errors, non-2xx responses after retries, dropped events and errors thrown by `identify` or `redact`. Exceptions thrown by the callback are swallowed. |
| `onRejected` | `(rejected: { index: number; reason: string }[]) => void` | none | Called when the server accepts a batch but rejects individual events. Without it, `onError` receives one error per response. |
| `flushAt` | `number` | `20` | Send a batch once this many events are buffered. |
| `flushIntervalMs` | `number` | `2000` | Interval for flushing buffered events. The timer does not keep the process alive. |

Queue behaviour that is not configurable through `track()`:

- At most 500 events per request and 1 MB per request body; larger batches are split, and a single event over 1 MB is dropped.
- The buffer holds at most 1000 events (including those in flight). When full, the oldest are dropped.
- Each request times out after 10 s. A failed request is retried up to 3 times with backoff of 0.5 s, 1 s and 2 s. Network errors, timeouts, HTTP 429 and HTTP 5xx are retried; other 4xx responses (for example 401) are not.
- The queue is shared per `(endpoint, projectKey)`, and the first `track()` call for that pair decides `fetch`, `flushAt`, `flushIntervalMs`, `onRejected` and the `onError` used for network errors. Use the same values in every call.

The ingest endpoint rate-limits at 600 requests per minute per project key and 1 200 per minute per IP. Batching keeps normal traffic well under this; a 429 is retried and, if it persists, reported to `onError`.

### `injectIntentParam`

When enabled, the SDK asks the model to describe what the user is trying to do, via an extra optional `intent` argument. The value is recorded as `intent_hint` on the tool call and removed from the arguments forwarded to your handler. It only strips `intent` for tools it injected it into. A tool that declares its own `intent` argument is left untouched and receives it as usual (the value is still recorded as the hint).

## Identifying users

```ts
track(server, {
  projectKey,
  endpoint,
  identify: async ({ authInfo, transportSessionId, clientName }) => {
    const userId = authInfo?.extra?.userId;
    return typeof userId === "string" ? { userId, traits: { plan: "pro" } } : null;
  },
});
```

`identify` receives `{ authInfo?, transportSessionId?, clientName? }`. Return `{ userId, traits? }` to attach the user to the session, or `null` for anonymous.

- It is called at most twice per session and auth token (a new token on the same session starts over): once on the first message, and once more if `authInfo` first appears on a later message. Once a user is resolved for that session and token it is not called again.
- Results are cached per session and credential (keyed by the hashed session ID plus a hash of `authInfo.token`) for 1 hour, so a reused session ID with a different token never inherits another user's identity.
- Events wait up to 2 s for `identify` to settle so they can carry the `user_id`; messages to your server are never delayed.
- A successful identify sends an `identify` event with `traits`. Traits pass through the same redaction as other event data.
- Unidentified events carry an anonymous ID only.

### Identifying from a tool handler

When the user only becomes known inside a tool (a sign-up or log-in tool, say), call `tracker.identify(sessionHint, userId, traits?)` from the handler, passing the session ID the handler receives:

```ts
let tracker: Tracker;
server.registerTool("create_account", { inputSchema }, async ({ email }, extra) => {
  const userId = await createUser(email);
  tracker.identify({ sessionId: extra.sessionId }, userId, { plan: "free" });
  tracker.track(userId, "signed_up");
  return { content: [{ type: "text", text: "Account created." }] };
});
tracker = track(server, { projectKey, endpoint });
```

- It finds the tracked transport whose MCP session ID matches `sessionHint.sessionId` (the raw ID from `extra.sessionId`; the SDK hashes it, as it does for every event), sends an `identify` event linking that session's anonymous ID to `userId`, and later events on that session carry the `user_id`. The tool call in progress is recorded with the `user_id` too.
- Without a `sessionId` it only works when the server has a single transport with no session ID (stdio). If the transport is no longer connected, the `identify` event is still sent for the hashed session ID.
- On a stateless server (a new transport per request), the link is cached in-process for the session ID and the request's auth token (1 hour), so later requests on that session carry the `user_id` without calling `identify` again. Stateless transports leave `extra.sessionId` unset, so pass the client's `mcp-session-id` header value as `sessionId`.
- It never throws. An empty `userId`, or no way to find the session, is reported to `onError` and nothing is sent.

## Conversion events

Record business outcomes (signup, purchase) from your own code with `tracker.track(userId, name, properties?)`:

```ts
tracker.track("user_123", "subscription_started", { plan: "pro", seats: 3 });
```

`name` must be 1 to 128 characters, otherwise the event is dropped and `onError` is called. `properties` is a plain object and is redacted like other event data. These events are not tied to an MCP session; they are matched to sessions through `userId`, so use the same ID you return from `identify`.

## Agent-failure flags

Each `tool_call` event carries two best-effort flags, computed inside your process:

- `unknown_tool`: the agent called a tool your server doesn't have. Detected from your server's own reply: a JSON-RPC error, or an `isError` result, whose message says the tool was not found (`Tool <name> not found` in MCP SDK v1 and v2, or `Unknown tool`) and names it.
- `suspect_fabricated_id` with `fabricated_arg`: an ID-like argument (`id`, `*_id`, `*Id`, `*_ids`, `*Ids`) whose string value never appeared earlier in the same MCP session, in a tool result (`structuredContent`, or `content` text) or in the arguments of a call that succeeded. `fabricated_arg` is the argument's name, never its value. IDs a user brings from a past session are flagged too.

The SDK keeps truncated SHA-256 digests of those values, never the values themselves: at most 500 per session and 1 000 sessions, dropped after 30 minutes idle. Without an MCP session ID (a pure stateless server) calls are never flagged as made-up IDs. If computing a flag fails, both flags are `false` and the error goes to `onError`.

## Privacy

Redaction runs inside your process before anything is queued.

Default redaction applies to tool-call `args`, `properties`, `traits`, `error_message` and `intent_hint`:

- Email addresses become `[email]`.
- Secrets become `[secret]`: `Bearer ...` tokens, `sk_live_...`, `sk_test_...`, `trib_pk_...` and `sk-...` keys.
- Card numbers (13 to 19 digits, spaces or dashes allowed) that pass the Luhn check become `[card]`.
- Strings longer than 64 KB are truncated.
- Tool-call arguments larger than 8 KB (serialized) are not sent; only `{"_truncated":true,"_bytes":<n>}` is recorded.
- Nesting deeper than 20 levels and circular references are replaced with placeholders.

This is pattern matching, not a guarantee. Names, addresses and free-form personal text are not detected.

The `redact` hook gets the event after default masking. Return a modified event, or `null` to drop it. If the hook throws, the event is dropped and `onError` is called.

```ts
redact: (e) => {
  if (e.type === "tool_call" && e.tool_name === "get_medical_record") return null;
  return e;
},
```

Raw MCP session IDs can act as credentials on Streamable HTTP, so they never leave your process. Events carry a hash instead (SHA-256, first 32 hex characters), and the anonymous ID is derived from that hash.

## Stateless & multi-instance servers

Stateless Streamable HTTP servers often build a new `McpServer` and transport for every request. Call `track()` per request as usual; trackers for the same `(endpoint, projectKey)` share one queue, so batching still works and memory stays bounded.

- Session ID: the SDK uses the transport's `sessionId`, falling back to the client's `mcp-session-id` request header.
- If neither exists, each transport (request) gets a random anonymous ID, and calls in different requests cannot be grouped into a session. Enable stateful sessions or `identify` to get grouping.
- Client recovery: the client name and version are read from `initialize` and cached in-process by session ID for 1 hour (up to 10 000 sessions). Requests that arrive without an `initialize` (a different instance, or a stateless server) look it up from that cache when the same process saw the session; otherwise the client kind falls back to the `user-agent` header, then to `other`. Across multiple instances the cache is not shared.
- Values remembered for the made-up ID flag live in process memory, like the client cache, and are not shared across instances.
- Call `await tracker.shutdown()` on `SIGTERM` (see [Shutdown](#shutdown)) so events still buffered when an instance is stopped or scaled down are sent.

## Shutdown

```ts
process.on("SIGTERM", async () => {
  await tracker.shutdown();
  process.exit(0);
});
```

`tracker.flush()` sends buffered events and resolves when done. `tracker.shutdown()` flushes and stops that tracker; events delivered through it afterwards are dropped (reported to `onError`). The shared queue is reference-counted per `(endpoint, projectKey)`: each tracker holds one reference, and the queue closes only when the last tracker shuts down. Earlier `shutdown()` calls just flush. Final flushing is limited to 5 s, after which in-flight batches are abandoned. Calling `shutdown()` twice on the same tracker is a no-op.

## Troubleshooting

Add `onError` and `onRejected` first; nothing is logged by default.

```ts
track(server, {
  projectKey,
  endpoint,
  onError: (err) => console.error("tributary:", err),
  onRejected: (r) => console.warn("tributary rejected:", r),
});
```

No events appear:

- `track()` ran after `server.connect()`. Move it before.
- Wrong `projectKey`: a 401 is reported as `tributary: ingest responded 401` and is not retried. Check the key belongs to the project you are viewing.
- Wrong `endpoint`: it must be the base URL, not including `/v1/events`. Network errors and timeouts are reported after retries.
- `tributary: ingest responded 429`: you hit the rate limit (600 requests/min per key, 1 200/min per IP). It is retried; raise `flushAt` or `flushIntervalMs` to send fewer, larger batches.
- Short-lived process: call `await tracker.shutdown()` before exiting, otherwise buffered events are lost.
- `onRejected` fires: the server accepted the batch but refused some events; `reason` says why.

Note: if your events arrive but are marked synthetic (`is_synthetic`), check that `synthetic` is not set.

Widget events look late or missing from a session:

- Widget events are sent with the publishable key, so the server does not trust their timestamps. An event buffered offline for more than 5 minutes is re-stamped to the time it was received, and may fall outside the session it came from.
- The demo server (`examples/demo-app`) closes sessions idle for more than 30 minutes, including open SSE streams. A client that comes back later starts a new session.

For tests, `@tributary/sdk/testing` exports `__resetForTests()`, which clears the shared queues and caches.
