# Production deployment

This is the checklist for putting Aptuvo on the internet. The code is ready; you create the accounts and paste the secrets.

Never paste secrets into chats, issues or commits. They go only into the Vercel dashboard (and, briefly, a local shell for seeding).

## 1. Accounts to create

1. **Vercel.** Create an account on the **Hobby (free)** plan. Import the GitHub repo your fork of this repo. Set **Root Directory** to `apps/web`. Leave the build and install commands alone: `apps/web/vercel.json` sets them (install from the repo root with a frozen lockfile; production builds run the database migrations, then `turbo run build --filter=web`; preview builds skip the migrations). Note your production domain, for example `https://<project>.vercel.app`.
   > **Note:** Upgrade to Pro ($20/mo) before Phase 5's background jobs or your first paying customer — Hobby is for non-commercial use.
2. **Neon (Postgres).** Create a project on the free tier. Copy the **pooled** connection string (the host contains `-pooler`). That is `DATABASE_URL`. The app turns on TLS and disables prepared statements for pooled hosts automatically.
   - If the migrations fail on the pooled URL during the build, temporarily set `DATABASE_URL` to the **direct** connection string (the same host without `-pooler`), redeploy, then switch back to the pooled string.
3. **ClickHouse Cloud.** Create a service on the cheapest tier, in the same region as Vercel (for example AWS us-east-1). Copy the HTTPS URL (like `https://xxxx.us-east-1.aws.clickhouse.cloud:8443`), the user and the password. Pick a database name, for example `tributary`; the migration creates it.
   - **IP access list:** allow access from anywhere (`0.0.0.0/0`). Vercel's outbound IPs are dynamic, so an allow-list cannot pin them; access relies on the strong generated password, so keep it secret.
   - **Idle services:** the cheapest tier pauses when idle. The first request after a pause can time out once while the service wakes up; retry it. The SDK retries failed ingest requests automatically.
4. **Upstash Redis.** In the Vercel project go to Storage / Marketplace, add Upstash Redis (free tier) and connect it to the project. This sets `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` for you.
5. **Resend.** Create an account (free tier) and create an API key.
   - Until you verify a domain, use `EMAIL_FROM` = `Aptuvo <onboarding@resend.dev>`. **Limitation:** with `onboarding@resend.dev` Resend only delivers to the email address of your own Resend account. Magic-link sign-in will not reach anyone else until you verify a sending domain in Resend and change `EMAIL_FROM` to an address on it.
6. **Google OAuth client** (Google Cloud Console, APIs & Services):
   - OAuth consent screen: user type **External**, app name = the product name (BRAND.name, currently "Aptuvo").
   - Credentials, Create credentials, **OAuth client ID**, application type **Web application**.
   - Authorized redirect URIs: `https://<vercel-domain>/api/auth/callback/google` and, for local testing, `http://localhost:3000/api/auth/callback/google`.
   - Copy the client ID and client secret.

## 2. Environment variables

In Vercel: **Project, Settings, Environment Variables**. Add each one for the **Production** environment only: untick **Preview** and **Development**. All 13 are required in production (the app refuses to start without them).

Preview deployments (from pull requests) skip the migrations and get none of these variables, so a preview build may fail. That is expected; production is what matters. Keeping the secrets out of previews means a pull request can never touch the production databases.

Also add `ENABLE_EXPERIMENTAL_COREPACK=1` for **all** environments (Production, Preview and Development). It lets Vercel use the pnpm version pinned in the repo's `packageManager` field.

| Variable | Value |
| --- | --- |
| `DATABASE_URL` | Neon pooled connection string |
| `CLICKHOUSE_URL` | ClickHouse Cloud HTTPS URL |
| `CLICKHOUSE_USER` | ClickHouse user |
| `CLICKHOUSE_PASSWORD` | ClickHouse password |
| `CLICKHOUSE_DB` | database name, for example `tributary` |
| `BETTER_AUTH_SECRET` | random secret, at least 32 characters (see below); the development default is refused |
| `BETTER_AUTH_URL` | `https://<vercel-domain>` (no trailing slash; must start with `https://`) |
| `GOOGLE_CLIENT_ID` | from step 1.6 |
| `GOOGLE_CLIENT_SECRET` | from step 1.6 |
| `RESEND_API_KEY` | from Resend |
| `EMAIL_FROM` | `Aptuvo <onboarding@resend.dev>` until a domain is verified |
| `UPSTASH_REDIS_REST_URL` | set by the Upstash integration |
| `UPSTASH_REDIS_REST_TOKEN` | set by the Upstash integration |

Three more variables switch on the AI layer (intent labelling and the weekly briefing). They are not part of the 13: without `ANTHROPIC_API_KEY` the AI features stay off and everything else works.

| Variable | Value |
| --- | --- |
| `ANTHROPIC_API_KEY` | a **separate** Anthropic API key for the app (not the one the traffic simulator uses). In the Anthropic Console, set a monthly spend cap on that key's workspace so a bug can never run up a bill |
| `CRON_SECRET` | random secret for the daily cron (see below). Once it is set in the project environment, Vercel sends it automatically to the cron as `Authorization: Bearer <secret>` |
| `INTENTS_ENABLED` | optional. `false` turns off all Claude calls; anything else, or unset, leaves them on |

Generate `CRON_SECRET` with `openssl rand -hex 32`.

Generate `BETTER_AUTH_SECRET` in a terminal:

```sh
openssl rand -base64 32
```

## 3. Deploy

Merge the PR to `main`; Vercel builds `main` as a production deployment. Alternatively run `vercel --prod` from the CLI. The build log must show the ClickHouse and Postgres migrations being applied before the Next.js build starts (migrations run only when `VERCEL_ENV` is `production`).

### Phase 5 deploy notes (AI layer)

The daily cron `/api/cron/daily` runs at 07:30 UTC (see `apps/web/vercel.json`), after the 06:17 UTC traffic simulator (section 4b), so the sample project's new sessions are labelled the same morning. It labels new sessions and rewrites the briefings. The dispatcher returns within seconds; each project's worker answers 202 and does its work in the background. To check a run, open Vercel, your project, **Logs**, and filter by `/api/cron`; a healthy run returns 200 for `/api/cron/daily` and 202 for each `/api/cron/project` request. A 401 means `CRON_SECRET` is missing from the Production environment (redeploy after adding it).

In Vercel → Project → Settings → Functions, make sure Fluid Compute is enabled (it lets background labelling after a page view run up to 60 s).

After the first deploy, run `pnpm --filter web ensure-sample-project --yes` again (section 4). It now also sets the sample project's key conversion to `signed_up`. Then label the sample project's existing history once, as described in [demo-app.md](demo-app.md), section 7.

### Phase 4 deploy notes (analytics pages)

The Phase 4 SDK sends new `tool_call` fields (`unknown_tool`, `suspect_fabricated_id`, `fabricated_arg`) that the old ingest rejects. So the order matters:

1. If Railway auto-deploys the demo app from `main`, pause it before merging (Railway, the demo service, Settings, turn off automatic deploys from the branch).
2. Merge, and let Vercel deploy production. Its build log must show ClickHouse migration `003` and Postgres (drizzle) migrations `0004` and `0005` being applied before the Next.js build.
3. Confirm the new production deployment is live (Deployments shows it as Current, and the dashboard's Overview page loads for the sample project).
4. Only then redeploy the Railway demo app (Deployments, Redeploy) and turn its auto-deploy back on.

## 4. Create the sample project in production

The sample project's scripts need exactly five variables (`ensure-sample-project` uses only `DATABASE_URL`). Export them in a local shell (do not write them to a file in the repo, and never commit them):

```sh
export DATABASE_URL=... CLICKHOUSE_URL=... CLICKHOUSE_USER=... CLICKHOUSE_PASSWORD=... CLICKHOUSE_DB=...
pnpm --filter web ensure-sample-project
```

Before writing anything the script prints the host it will use. For a non-local host it refuses to run unless the variables are set explicitly (it never falls back to local defaults for a remote target) and you pass `--yes`. Check that the printed host is your production Neon host, then re-run with confirmation:

```sh
pnpm --filter web ensure-sample-project --yes
```

It creates the `prj_sample` row and its default funnel, sets the key conversion to `signed_up`, and writes no events. The sample data comes from the traffic simulator (section 4b) and its one-off 12-week backfill ([demo-app.md](demo-app.md), section 6).

Close the shell afterwards.

## 4b. Keeping the sample project fresh

A scheduled GitHub Actions workflow (`.github/workflows/traffic-sim.yml`) runs the traffic simulator once a day (06:17 UTC) against the sample project, so its data never goes stale.

1. Create a secret key for `prj_sample`. This needs only `DATABASE_URL`, and the same guard as `ensure-sample-project` applies: it prints the Postgres host, and for a non-local host it refuses to run unless `DATABASE_URL` is set explicitly and you pass `--yes`. Run `ensure-sample-project` first; the script fails with "Run ensure-sample-project first" if `prj_sample` does not exist.

   ```sh
   export DATABASE_URL=...   # production Neon
   pnpm --filter web create-sample-key          # check the printed host, then:
   pnpm --filter web create-sample-key --yes
   ```

   The key is shown once. Close the shell afterwards.
2. In GitHub, go to Settings, Secrets and variables, Actions, and add three repository secrets: `ANTHROPIC_API_KEY`, `SIM_TRIBUTARY_KEY` (the key from step 1) and `TRIBUTARY_ENDPOINT` (your production URL, for example `https://<domain>`). Until all three exist, the workflow skips with a notice instead of failing.
3. Run it once to check: Actions, traffic-sim, Run workflow (optionally change `sessions`, default 15; leave `backfill_weeks` empty, it is only for the one-off backfill in [demo-app.md](demo-app.md), section 6). Then confirm new sessions appear in the sample project.

Cost is roughly a few cents per day with Haiku 5.5 (15 sessions, capped at 400000 tokens). To pause it, disable the workflow under Actions, traffic-sim, the menu, Disable workflow.

## 5. Rotating secrets

1. Create the new value at the provider (new Neon password, ClickHouse password, Resend key, Google client secret, Upstash token) or generate a new `BETTER_AUTH_SECRET`.
2. Update it in Vercel under Settings, Environment Variables (Production).
3. Redeploy (Deployments, latest, Redeploy) so the new value is picked up.
4. Revoke the old value at the provider.

Rotating `BETTER_AUTH_SECRET` signs everyone out. Rotating the Neon or ClickHouse password also affects your local seeding shell.

## 6. Production smoke checklist

Record the result of each:

- [ ] (a) Sign in with Google.
- [ ] (b) Sign in with a magic link sent to your email.
- [ ] (c) Create a project and key; run the demo app locally with `TRIBUTARY_ENDPOINT=https://<domain>`; the setup page flips to connected and the session appears.
- [ ] (d) The sample project shows its banner and data.
- [ ] (e) Open another org's project URL from a second account: 404. Sign in to the second account with **Google**: while `EMAIL_FROM` uses Resend's onboarding sender, magic links only reach your own Resend address.
- [ ] (f) `curl` the ingest endpoint with a bad key: 401.
- [ ] (g) `ANTHROPIC_API_KEY` and `CRON_SECRET` are set in Production, and the Anthropic key has a monthly spend cap in the Console.
- [ ] (h) The sample project's Intents page lists intents after the backlog run, and its Briefing shows cards.
- [ ] (i) A live Claude session on your own project gets a provisional intent label shortly after it ends.
- [ ] (j) The next 07:30 UTC cron run shows in Vercel, Logs (filter `/api/cron`): status 200 for `/api/cron/daily`, 202 for each `/api/cron/project`.
- [ ] (k) `curl https://<domain>/api/cron/daily` without the header: 401.
- [ ] (l) In Vercel → Project → Settings → Functions, make sure Fluid Compute is enabled (it lets background labelling after a page view run up to 60 s).
