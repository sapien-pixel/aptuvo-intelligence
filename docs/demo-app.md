# Demo app: deploy and connect to Claude

This is the guide for putting the Trip Planner demo app on the internet and connecting it to Claude, so you can show a real agent app being tracked by Aptuvo. It assumes the Aptuvo web app is already live at https://tributary-phi.vercel.app (see [deploy.md](deploy.md)).

Never paste keys into chats, issues or commits. They go only into the Railway dashboard, GitHub secrets, or a local Terminal that you close afterwards.

Cost: Railway Hobby is about $5/month. The daily traffic simulator costs cents per day.

## 1. Create the keys in Aptuvo

1. Sign in at https://tributary-phi.vercel.app and create a project named **Trip Planner demo**.
2. Open the project's **Setup** page.
   - Under **Browser keys**, create a key. It starts with `trib_pub_`. This is `DEMO_PUBLISHABLE_KEY`. It is safe to ship inside the app UI.
   - Under **Server keys**, create a key. It starts with `trib_pk_`. This is `TRIBUTARY_KEY`. Keep it secret.
3. Keys are shown once. Keep them in a password manager until step 2 is done.

## 2. Deploy to Railway

1. Create a Railway account and pick the **Hobby** plan.
2. New Project, **Deploy from GitHub repo**, choose your fork of this repo.
3. Open the service, Settings:
   - **Root Directory**: leave it as the repo root (the Docker build needs the whole workspace). Do not set it to `examples/demo-app`.
   - **Config-as-code / Railway config file path**: `examples/demo-app/railway.json`. It selects the Dockerfile builder (`examples/demo-app/Dockerfile`) and the `/health` healthcheck.
4. Open the service, **Variables**, and add these four. Add them before the first build finishes (or redeploy afterwards):

   | Variable | Value |
   | --- | --- |
   | `DEMO_PUBLISHABLE_KEY` | the `trib_pub_...` browser key |
   | `TRIBUTARY_ENDPOINT` | `https://tributary-phi.vercel.app` (must be `https`: Claude blocks `http` inside the app UI) |
   | `TRIBUTARY_KEY` | the `trib_pk_...` server key |
   | `NODE_ENV` | `production` |

   How they are used: the Dockerfile declares `ARG DEMO_PUBLISHABLE_KEY` and `ARG TRIBUTARY_ENDPOINT`, and Railway passes service variables to the build for each declared `ARG`, so those two are embedded in the UI at build time. The build fails on purpose if `DEMO_PUBLISHABLE_KEY` is missing or `TRIBUTARY_ENDPOINT` is not an `https://` URL. If you change either of those two later, you must trigger a new build (Deployments, Redeploy); restarting is not enough. `TRIBUTARY_KEY` is read only when the server starts and is never baked into the image. Railway sets `PORT` itself and the server listens on it; do not set it.
5. Settings, Networking, **Generate Domain**. Note it, for example `https://<name>.up.railway.app`.
6. When the deploy is green, open `https://<domain>/health`. It must show `ok`.

## 3. Connect it to Claude

You need a Claude Pro plan.

1. In Claude, open **Settings, Connectors** and choose **Add custom connector**. The menu names move around; look for "Connectors", "Integrations" or "Customize", and an "Add custom connector" option.
2. Name: `Trip Planner`. URL: `https://<domain>/mcp`. Add it. No sign-in is needed.
3. In a new chat, open the tools menu and enable **Trip Planner**.
4. Ask: `Plan a weekend in Lisbon for 4 people`. Claude calls the trip tools and the trip planner appears inside the chat. Click around and press Save.

## 4. Check it in Aptuvo

Open the **Trip Planner demo** project, then **Sessions**. You should see a session with client Claude containing:

- the tool calls `search_trips` and `get_trip_details`,
- the intent text: Claude's stated reason for each call (inferred intent),
- UI actions from clicking in the app: `trip_opened` and `save_clicked`.

Then confirm these four things before calling the deploy done:

1. **The UI receives `_meta`.** UI actions in the session carry the same session as the tool calls; if the session shows tool calls but no UI actions after you clicked, the app UI did not get the tool result's `_meta` (`tributary/ctx`).
2. **One session per conversation.** A single chat shows up as one session, including calls the UI itself makes (pressing Save calls `save_itinerary` from inside the app). Several sessions for one chat means the session is being split.
3. **The dockerignore was applied.** In the Railway build log, the build context step shows a small context (a few MB): `examples/demo-app/Dockerfile.dockerignore` keeps `node_modules`, `dist`, `.git` and `.env*` files out of the image.
4. **The browser key cannot send server events.** From a local Terminal, post a `tool_call` with the publishable key; it must be rejected:

   ```sh
   curl -s https://tributary-phi.vercel.app/v1/events \
     -H "Authorization: Bearer $DEMO_PUBLISHABLE_KEY" -H "content-type: application/json" \
     -d '{"schema_version":1,"events":[{"event_id":"00000000-0000-4000-8000-000000000001","timestamp":"2026-01-01T00:00:00Z","transport_session_id":null,"user_id":null,"anonymous_id":"a","client":"claude","client_name":"c","client_version":"1","sdk_version":"0","is_synthetic":false,"type":"tool_call","tool_name":"x","args":"{}","intent_hint":null,"duration_ms":1,"is_error":false,"error_message":null,"result_size":0}]}'
   ```

   The answer must say `"accepted":0` with the reason `event type not allowed for publishable key`.

## 5. First real simulator run

The simulator fakes traffic against the **sample** project using real Claude calls. Do the first run by hand. You need an Anthropic API key (about $10 of credit is plenty) and the sample project's secret key from deploy.md section 4b.

> **Warning:** `SIM_TRIBUTARY_KEY` must be the **sample** project's server key (from `create-sample-key`), never the Trip Planner demo key or any real project's key. Every simulated session is written to whichever project that key belongs to.

In a local Terminal (never in chat), from the repo root:

```sh
pnpm install && pnpm turbo run build --filter=traffic-sim...
export ANTHROPIC_API_KEY=...        # your Anthropic key
export SIM_TRIBUTARY_KEY=...        # secret key for the sample project (create-sample-key)
export TRIBUTARY_ENDPOINT=https://tributary-phi.vercel.app
pnpm --filter traffic-sim start --sessions 3
```

Expected cost is well under one cent with Haiku 5.5. Check the sample project: new sessions should appear. Close the Terminal afterwards.

Then add the three GitHub Actions secrets (`ANTHROPIC_API_KEY`, `SIM_TRIBUTARY_KEY`, `TRIBUTARY_ENDPOINT`) as described in deploy.md section 4b, and run the workflow once: Actions, traffic-sim, Run workflow.

## 6. One-off 12-week backfill of the sample project

The sample project should look like an app with history: 12 weeks of growth and returning users. The backfill runs 1,500–2,000 real simulated sessions now and dates each one back to a planned time in the last 12 weeks (weekday evenings busiest, volume growing from 0.5× to 1.5× over the weeks, 150 recurring users who keep coming back). Afterwards the old scripted sample data is deleted. Every simulated event is marked synthetic and goes only to the sample project.

**Do not start step 5 without checking the cost estimate from step 2.**

1. **Read tokens per session from the last daily run.** In GitHub, Actions, traffic-sim, open the latest successful run, and find the `Total |` line in the "Run traffic simulation" step. Divide `tokens` by `sessions`. For example, `sessions: 15 ... tokens: 93,000` is 6,200 tokens per session.
2. **Print the estimate and check it.** In a local Terminal, from the repo root (no keys needed; nothing runs without `--yes`):

   ```sh
   pnpm install && pnpm turbo run build --filter=traffic-sim...
   pnpm --filter traffic-sim start --sessions 1800 --backfill-weeks 12 --estimate-from 6200
   ```

   It prints one `Estimate |` line: the total tokens, the estimated cost, and the cost if every token were billed at the output price (the ceiling). Decide from that line whether to go ahead. Choose `max_tokens` for step 5 at about 1.5× the estimated tokens (for 1,800 × 6,200 = 11,160,000 tokens, use `17000000`); the run stops there whatever happens.
3. **Run a short trial backfill.** First check the organisation's API rate limits for the `ANTHROPIC_API_KEY` (Claude Console, Settings, Limits): at a low tier, use `concurrency` `2` instead of `4` here and in step 5. Then Actions, traffic-sim, Run workflow, with `sessions` `40`, `backfill_weeks` `12`, `concurrency` `4` (or `2`), and the default `max_tokens`. It takes a few minutes. In its `Total |` line almost all 40 sessions should be completed, with no `stopped after ... consecutive failed sessions`; if many failed with `rate_limited`, lower the concurrency and try again. Its events are received before `T`, so step 7 deletes them with the old data.
4. **Note the start time `T`** in UTC, just before starting step 5, for example `date -u +%Y-%m-%dT%H:%M:%SZ` gives `2026-11-28T09:00:00Z`. Everything ingested before `T` is the old data that step 7 deletes. The run also prints its own start time near the top of its log (`Start | ...`); `T` must be before it.
5. **Run the backfill via the workflow.** Actions, traffic-sim, Run workflow, with `sessions` `1800`, `backfill_weeks` `12`, `concurrency` `4` (or what step 3 showed works), and `max_tokens` from step 2. Running the workflow with `backfill_weeks` set is the go-ahead (it passes `--yes`), so only do it after the founder's yes. It takes a few hours; leave it running. It stops taking new sessions after 330 minutes and prints its summary before GitHub's 6-hour job limit. Don't run it twice: a second run adds another 12 weeks of sessions on top.
6. **Check the summary.** At the end of the "Run traffic simulation" step:
   - `Total |`: sessions run and completed (most should complete), tokens, and estimated cost. It ends with why the run stopped early, if it did: `stopped at --max-tokens` (the token cap), `stopped at --deadline-minutes 330` (out of time), or `stopped after 5 consecutive failed sessions` (Claude API errors, usually rate limits; the `Stopping:` line in the log gives the last error). Sessions run in a shuffled order, so a run that stops early has fewer sessions in every week, not a gap in the newest weeks. Check the `Backfill |` line (below): if all 12 weeks are there and still grow towards the newest, the data is usable. If far fewer sessions ran than planned, don't go on to step 7; stop and decide with the founder what to do before deleting anything. If the step has no `Total |` line at all, the job was killed before it could finish; treat it like a run that stopped early and ask before going on.
   - `Flags |`: some sessions with unknown-tool and made-up-ID flags (the failure-trigger goals).
   - `Backfill |`: sessions per week for all 12 weeks, growing from the oldest week to the newest.

   Then open the sample project in Aptuvo: Overview and Retention should show 12 weeks of data.
7. **Delete the old data.** With the production variables exported as in [deploy.md](deploy.md) section 4:

   ```sh
   pnpm --filter web retire-sample-script --before T        # read-only: prints the host and how many events it would delete
   pnpm --filter web retire-sample-script --before T --yes  # deletes them
   ```

   Run the first command, check that the host is your production ClickHouse host and that the count looks right (the old sample data plus the daily runs before `T`), and only then run the second.

   It deletes only the sample project's events received before `T`: the old scripted data and earlier daily runs. The backfilled events were received after `T`, so they stay. It refuses a `T` in the future or more than 30 days ago.
8. **Make sure the sample project row and its default funnel are in place:**

   ```sh
   pnpm --filter web ensure-sample-project --yes
   ```

   Close the Terminal afterwards. The daily workflow keeps running as before and adds a few sessions each day.

## 7. Label the sample project's history (one-off)

The backfilled sessions have no intent labels yet. `label-backlog` asks Claude to label them in one go. Run it once after the AI-layer deploy and after step 6. It only labels sessions that are still unlabelled, so re-running is safe.

Use **your own terminal window**, and do everything in that one window: each `!` line in Claude Code starts a fresh shell, so exports made there do not carry over.

1. Export the production values (never write them to a file in the repo):

   ```sh
   export DATABASE_URL=... CLICKHOUSE_URL=... CLICKHOUSE_USER=... CLICKHOUSE_PASSWORD=... CLICKHOUSE_DB=... ANTHROPIC_API_KEY=...
   ```

2. Read-only estimate. It prints the hosts, how many sessions are pending, and a cost estimate, and calls nothing:

   ```sh
   pnpm --filter web label-backlog --project prj_sample
   ```

   Check that the hosts are your production ones. The estimate is about $0.20 for roughly 2,000 sessions. Go ahead only if you're happy with it.
3. After the yes, run it:

   ```sh
   pnpm --filter web label-backlog --project prj_sample --yes
   ```

4. Open the sample project's Intents page: intents should be listed with session counts. Close the terminal afterwards.

After this, the daily cron (07:30 UTC, after the 06:17 UTC traffic simulator) labels each day's new sample sessions and rewrites the Briefing; no further backlog runs are needed.

## 8. Local UI fixture (development only)

For UI work and screenshots there is a local-only project with three weeks of realistic Trip Planner traffic. It never touches a deployed database: the script exits unless both Postgres and ClickHouse are on `localhost`, and there is no override.

```sh
pnpm --filter web seed-ui-fixture
```

It deletes and recreates two projects owned by the dev user `ui@tributary.local` (created if missing):

- `prj_ui_fixture` ("Trip Planner (UI fixture)"): about 3,500 sessions over the last 21 days across ChatGPT, Claude and other clients, about 8% flagged tool calls, identified and anonymous users, `signed_up` as the key conversion, the default funnel (search_trips → get_trip_details → save_itinerary → signed_up) plus a second per-user funnel, intent labels on every session and today's Briefing. In the last 7 days weekend getaways grow, flight comparisons convert worse and `get_trip_details` sees more made-up trip ids, so the Briefing has something to say.
- `prj_ui_empty`: a project with no events, for empty states.

The data is deterministic (seeded), so re-running gives the same counts. Labelling and the Briefing go through the real code paths with a scripted fake Claude; no API key is needed and Claude is never called. It takes about a minute.

To sign in as the fixture user, run the dev server without `RESEND_API_KEY`, request a link for `ui@tributary.local` on `/sign-in` and open the `[dev] magic link for …` URL from the server output. The screenshot harness in `.superpowers/ui-check/` (git-ignored) does this for you; see its README.

## Later: ChatGPT

ChatGPT developer mode needs a paid ChatGPT plan. When you have one, enable developer mode in its settings, add a custom connector/app, and use the same `https://<domain>/mcp` URL. The app reports itself as ChatGPT, so those sessions show up separately in Tributary.

## Demo script for pitches

1. Open Claude with the Trip Planner connector enabled and say: "Plan a weekend in Lisbon for 4 people."
2. Show the trip planner UI appearing inside the chat. Open a trip and click Save.
3. Switch to Aptuvo and open the Trip Planner demo project, Sessions.
4. Open the new session: point out the tool calls, Claude's stated reason for each call (inferred intent), and the UI actions (`trip_opened`, `save_clicked`).
5. Explain that this came from one line of SDK code in the app, plus the widget inside the UI.
6. Open the sample project to show what a busy app looks like: many sessions, funnels, drop-offs (kept fresh daily by the simulator).
7. Close with: you see what people ask for, not just which tools were called.

## Troubleshooting

- **The UI does not appear in Claude.** The endpoint is not `https`, or `DEMO_PUBLISHABLE_KEY` is wrong (for example a server key). Fix the variable and **redeploy** (a rebuild is required, not a restart).
- **Connector errors when adding or using it.** Open `https://<domain>/health`. If it is not `ok`, check the Railway deploy logs. Make sure the URL ends in `/mcp`.
- **No session shows up in Tributary.** Check `TRIBUTARY_KEY` (a `trib_pk_` key from the Trip Planner demo project) and that `TRIBUTARY_ENDPOINT` is correct; the Railway logs print `tributary:` errors.
- **One conversation appears as several sessions.** Railway restarted the service, which drops its in-memory sessions. Start a new chat; this is expected after redeploys.
- **Build fails with "DEMO_PUBLISHABLE_KEY is required".** The variable is missing or was added after the build; add it and redeploy.
