# Deployment

How MAET runs in production, how a release is proven live, and how to rebuild the data stores from nothing. The system context is in [ARCHITECTURE.md](ARCHITECTURE.md); the project overview is the [README](../README.md).

## Targets

| Tier | Platform | Identifier | URL | Revision proof |
|---|---|---|---|---|
| Frontend (SSR + same-origin `/api/market/*` fallback) | Vercel project `maet` (`prj_qfc8C1VIjl8mYuGZ2OKpjw63ykAs`, root directory `src`) | production alias | https://maet-pi.vercel.app | response header `x-maet-build: <commit>` |
| Backend (tRPC, SSE, in-process workers) | Render web service `MAET` (`srv-d8vpp89o3t8c73bisivg`, free plan, Node 22) | `main` autodeploy | https://maet.onrender.com | `/api/health` and `/api/ready` field `version` (`RENDER_GIT_COMMIT`) |
| Database + auth | Supabase, Vercel Marketplace resource `maet-db` (free, `sfo1`, project ref `sgmlqbplwoznxazebkka`) | Supavisor transaction pooler (6543) for the app, session pooler (5432) for migrations | — | `/api/ready` `checks.database` |
| Redis | Upstash, Vercel Marketplace resource `maet-redis` (free, `pdx1`) | `rediss://` URL in `UPSTASH_REDIS_URL` | — | `/api/ready` `checks.redis` |

`maet-backend` (`srv-d7s89mvlk1mc73djjoh0`) on the same Render workspace deploys a different repository (`indian-algo-trading-platform`) and is not part of this system.

- **Frontend build.** Vercel runs `bun run build` (`vercel.json`) and serves the prebuilt Nitro output in `.vercel/output`. Security headers and `x-maet-build` are set in `src/vite.config.ts`, because Vercel ignores `vercel.json` `headers` for Build Output API deployments.
- **Backend build.** `render.yaml`: `cd .. && bun install && cd server && bun run build`, start `node .output/server/index.mjs`, `NODE_VERSION=22`, health check `/api/health`. The build filter covers `server/**`, `shared/**`, `package.json`, `bun.lock`, `render.yaml` and `tsconfig.json`, so shared-code and lockfile changes redeploy the backend too. Bun runs the tests; Node runs production, which is why CI boots the built bundle on Node 22.
- **CORS.** `FRONTEND_ORIGIN` (set in `render.yaml`) is a comma-separated list of exact origins. Unset, `server/middleware/cors.ts` allows only the local dev hosts and the Vercel hosts.
- **Database connection.** The application connects through the Supavisor **transaction** pooler (port `6543`, `sslmode=require`). Render has no IPv6, so the direct `db.<ref>.supabase.co` host is unreachable from it.

## Health contract

- `GET /api/health` is liveness. It always answers HTTP 200, because Render restarts an instance on non-2xx and a restart cannot repair an external outage. Body: `status` (`ok`/`degraded`), `version`, `uptime`, `checks.{database,redis,orchestrator,marketData}`, `databaseCircuit`. `database` is a live `select 1` and `redis` a live `PING`, each with a 2 s timeout and cached for 10 s.
- `GET /api/ready` is readiness. Same body; HTTP 503 unless every check (database, Redis, orchestrator, market data: live Angel One or the Yahoo fallback) passes. Release gates use this route.
- `GET /health/detailed` needs an admin JWT: row counts, dead-letter-queue stats, the last ingestion runs and source staleness.

Database connectivity failures surface from tRPC as `SERVICE_UNAVAILABLE` (503), not as 500.

## Production ingestion monitor

`.github/workflows/production-monitor.yml` runs from the default branch. On weekdays it requests the backend's `/api/health` every 10 minutes from **18:15–21:05 IST** (12:45–15:35 UTC), covering the 18:30 daily ingestion window, scheduling delays, and the existing two-hour retry backoff. Render Free sleeps after 15 minutes without inbound traffic; an in-process timer cannot wake it. This adds roughly 75 awake hours per month including the idle tail, below the 750-hour allowance before other traffic.

Every day at **21:00 IST** (15:30 UTC), the monitor reads `/api/ready` and `dataQuality.getPublicReport` for `nifty50`. It fails unless readiness is HTTP 200, the newest stored daily candle is at most one exchange session behind `latestCompletedSession`, and **at least 90% of the universe is fresh** according to the report's per-symbol classification. It logs stale/missing symbols and their newest dates: a few charts refreshed on demand must not hide a stalled daily job. Session lag comes from the report's NSE calendar, not calendar-day subtraction. These database-backed requests also mitigate Supabase Free pausing projects after roughly seven days of low activity. Liveness/readiness test dependencies, not candle freshness; a green health response alone is not an ingestion guarantee.

See **GitHub → Actions → Production Monitor** for failures and logs; enable GitHub Actions failure email notifications under your account's notification settings. **Run workflow** manually checks readiness/freshness without triggering ingestion. Locally, the same read-only check is `bun run scripts/production-monitor.ts` (exit 1 on failure). Scheduled workflows activate only after the workflow reaches the default branch.

The daily processor already upserts a bounded rolling **365 calendar days** of daily and weekly history per symbol, including missed sessions; it does not fetch only today. Yahoo daily bars keep the provider's session-open timestamp (09:15 IST / 03:45 UTC). A fatal failure or failure of every market-data symbol now rejects the run, leaves the completion marker unset, and retries after the existing two-hour lock/backoff. Non-dry runs record their running and terminal outcome in `ingestion_runs` under source `daily-processor`; partial symbol failures remain visible as `partial`.

**This is a mitigation, not durable scheduling.** GitHub cron can be delayed or missed, and sleeping/restarted Render processes lose timers. Paid always-on compute plus an external durable scheduler/worker is the real fix.

## Dependency maintenance

Dependabot checks the Bun workspace packages (`/`, `/src`, `/server`, `/shared`) and GitHub Actions weekly. Minor and patch updates are grouped; major upgrades remain separate. Review and merge these PRs through the release gates below.

Repository administrators must enable Dependabot alerts and security updates in GitHub's code security settings separately; committing `.github/dependabot.yml` does not enable those settings. The Bun updater currently supports version updates, not automatic security updates, so also run `bun audit` when reviewing dependency changes.

Zod 3 remains in use pending a validation-contract migration. [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) has no patched 3.x release; the collection-bound fix is in the v4 implementation, not its `zod/v3` compatibility export. Network-facing tRPC collection schemas are affected. The existing `/api/` middleware rejects declared bodies over 256 KiB with 413 and chunked bodies without a declared length with 411. This limits ordinary JSON request bodies but does not cap query-string input or enforce streamed byte counts, and is not a complete substitute for upgrading validation.

## Release gates (every push to `main`)

```mermaid
flowchart LR
    push(["push to main"]) --> ci["CI Validation Workflow"]
    push --> rd["Render autodeploy"]
    push --> vc["Vercel production build"]
    rd --> vr["Verify Render Deployment<br/>/api/ready = 200 and version = SHA<br/>then smoke-deploy --backend-only"]
    vc --> vv["Verify Vercel Production<br/>x-maet-build = SHA"]
```

1. **CI Validation Workflow** (`.github/workflows/ci.yml`): typecheck, lint, test wiring, unit tests, the Postgres integration, concurrency and advanced suites, Playwright, the frontend build plus bundle budget (`check:bundle`), and the backend build **booted on Node 22** (catches Bun-only APIs such as `Promise.withResolvers` on older Node).
2. **Verify Render Deployment** (`.github/workflows/deploy-render.yml`, runs when backend inputs change): polls `/api/ready` for up to 15 minutes until it answers 200 **and** `version == $GITHUB_SHA`, then runs `scripts/smoke-deploy.ts --backend-only`. Read-only.
3. **Verify Vercel Production** (`.github/workflows/verify-vercel.yml`): polls `https://maet-pi.vercel.app/` until HTTP 200 **and** `x-maet-build == $GITHUB_SHA`. A rate-limited, failed or unpromoted build therefore fails the workflow instead of silently leaving an older revision live.

Neither verification workflow deploys anything; Render and Vercel deploy `main` themselves.

### Smoke test

`bun run scripts/smoke-deploy.ts --sha <commit>` checks both tiers (add `--backend-only` to skip the frontend). Every request is a GET, HEAD or OPTIONS. Six checks:

| Check | Passes when |
|---|---|
| backend readiness | `/api/ready` answers 200 for the expected commit |
| frontend revision | the alias serves `x-maet-build: <commit>` |
| CORS preflight from the frontend origin | the backend allows `https://maet-pi.vercel.app` |
| auth boundary on `paperTrading.getState` | an anonymous call is refused with 401 |
| public DB-backed query `companies.searchCompanies` | answers with data |
| quotes API | `/api/market/quotes` answers |

### Load test

`bun run scripts/load-test.ts --base http://127.0.0.1:3000 --concurrency 20 --requests 1000` sends a bounded number of read-only GETs to a **local or staging** backend and prints per-route latency percentiles and status counts. It refuses `maet.onrender.com` and `maet-pi.vercel.app` (exit 2) and exits 1 on any 5xx, network error or a route whose p95 exceeds `--p95-budget-ms` (default 1000).

## Vercel preview quota

Vercel project setting **Ignored Build Step** = `if [ -f scripts/vercel-ignore-build.sh ]; then bash scripts/vercel-ignore-build.sh; else exit 1; fi` (the script is `src/scripts/vercel-ignore-build.sh`; Vercel's root directory is `src`). Vercel treats any exit code other than 0/1 as a failed deployment, so the `-f` guard keeps branches created before the script existed from failing with exit 127.

Production always builds. A preview builds only when the commit message contains `[preview]`. Preview builds from parallel PRs used up the Hobby deployment quota twice (`Deployment rate limited — retry in 24 hours`), which blocked production builds; CI already builds the frontend and runs Playwright on every PR. A `src/vercel.json` was tried first and broke SSR packaging (every page 500, `ERR_PACKAGE_IMPORT_NOT_DEFINED #tanstack-router-entry`), so the rule lives in the project setting.

Previews have no `VITE_API_URL` (the variable exists only for Production), so preview pages cannot reach a backend and never touch production data.

## Environment placement

| Where | Variables |
|---|---|
| Render dashboard (`render.yaml` lists them with `sync: false`) | `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL` (transaction pooler, 6543), `UPSTASH_REDIS_URL`, `ANGELONE_MASTER_KEY`, `ANGELONE_API_KEY`, `ANGELONE_CLIENT_ID`, `ANGELONE_PIN`, `ANGELONE_TOTP_SECRET`, optional `ALERT_WEBHOOK_URL`, `NSE_HOLIDAYS_JSON`, `BIGQUERY_PROJECT`, `BIGQUERY_DATASET`, `GOOGLE_APPLICATION_CREDENTIALS` (a Render secret file path) |
| `render.yaml` (committed values) | `NODE_VERSION=22`, `FRONTEND_ORIGIN` |
| Vercel (Production) | `VITE_API_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` |

A frontend built without `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` has no fallback project: the sign-in pages say "Sign-in is not configured" and no request goes to Supabase.

## Production migrations

Run from a trusted machine, never from CI. `server/scripts/apply-migrations.ts` never picks a database on its own: it migrates `MIGRATION_DATABASE_URL` (or `TEST_DATABASE_URL` only when `NODE_ENV=test`) and otherwise exits with an error. Files run in lexicographic order; each file and its `_applied_migrations` row commit in one transaction, so a failure leaves earlier migrations applied and the failing one rolled back.

1. Take a `pg_dump` of any database that already holds data.
2. Apply through the Supabase **session** pooler (port 5432 on the pooler host):
   ```bash
   export MIGRATION_DATABASE_URL='<session pooler URI, port 5432>'   # same shell for both commands
   bun run server/scripts/apply-migrations.ts
   bun run verify:db -- --url-env=MIGRATION_DATABASE_URL   # read-only; verify:db never reads .env files
   ```
3. `verify:db` (`server/scripts/verify-db-restore.ts`) runs inside a read-only transaction that is always rolled back: migration history, schema against Drizzle, key-table row counts, paper invariants (ledger sums to cash, no fill on another user's or generation's order, no non-positive position) and RLS on the `paper_*` tables. Exit codes: 0 pass, 1 failure, 2 cannot connect, 3 usage error.

A database whose earlier migrations were applied by hand has no `_applied_migrations` table; the runner would create it and apply **every** file, and not every historical migration is safe to re-run. Before the first run, create `public._applied_migrations (name text primary key, applied_at timestamptz not null default now())` and insert the names of the files that database already has. On Supabase the runner leaves the existing `auth` schema, `auth.uid()` and roles untouched and only creates stand-ins where they are missing (it checks for `auth.users` first, because Supabase does not grant `postgres` CREATE on schema `auth`).

## Encrypted database backups (Supabase Free)

Supabase Free has **no automatic backups or PITR**. `Encrypted database backup` (`.github/workflows/db-backup.yml`) takes a logical backup daily at **03:23 UTC**, and supports `workflow_dispatch`. GitHub schedules are best-effort; monitor failed or missing runs and enable Actions failure notifications. The schedule starts only after this workflow reaches `main`; trigger it manually once after merging.

- **Coverage:** every schema object and every row in `public` and `auth`, including Supabase Auth users and paper accounts, orders, fills and ledger entries. The `postgres:17` Docker image supplies `pg_dump` for production PostgreSQL 17.12. The source connection is forced read-only and uses the **session** pooler (5432), never the app's transaction pooler (6543).
- **Platform exclusions:** `storage`, `realtime`, `vault`, `supabase_functions` and other Supabase-managed schemas are not application stores. On 2026-12-24, storage buckets/objects/multipart uploads/vector indexes, realtime messages/subscriptions and vault secrets were empty; the only rows in the omitted tables were Supabase's own storage/realtime migration history. Reassess coverage before using those services for app data. This is not a complete Supabase project/configuration or object-storage backup.
- **Encryption:** pg_dump's compressed custom archive is encrypted with GPG symmetric **AES256**, using a randomly generated 48-byte (base64) passphrase and GPG's passphrase KDF/integrity protection. Symmetric encryption keeps recovery independent of a private-key installation; the high-entropy passphrase must be retained separately. Only `*.dump.gpg` is uploaded, never plaintext. The passphrase is fed on stdin, credentials go through environment variables, and diagnostics that could contain secrets are withheld. Plaintext temporary files are removed on success or failure.
- **Retention/location:** repository **Actions → Encrypted database backup → successful run → Artifacts → `database-backup-<run-id>-<attempt>`**, retained for **30 days**. Repository readers may download the encrypted artifact; it is not usable without the passphrase. Keep an additional independently stored encrypted copy if recovery must survive repository/account loss.
- **Secrets:** Actions secrets `BACKUP_DATABASE_URL` (same production pooler host/credentials, port 5432, `sslmode=require`) and `BACKUP_PASSPHRASE`. The owner's decryption copy is in the gitignored `C:/Users/TANMAY/OneDrive/Desktop/maet/.env.backup.local`. Store that passphrase in an owner-controlled password manager as well; losing it makes existing artifacts unrecoverable. Rotating it requires retaining old passphrases for older artifacts.
- **Failure behavior:** missing secrets, dump/encryption errors, and missing/failed artifact uploads fail the job. No failure is converted to success.

### Restore an artifact into an isolated database

Requirements: Bun, Docker, GPG, authenticated `gh` with repository Actions read access, and an empty PostgreSQL **16+** target accessible from Docker. Never restore untrusted dumps. The script refuses both current production hostnames (session/transaction pooler and direct endpoint), rejects URL host overrides/multi-host lists, and refuses a nonempty target. Keep the production-host guard in `scripts/backup-common.ts` current if production moves. It does not support restoring directly over the live Supabase project.

From the repository root in Bash/Git Bash (the local `maet-pg` container exposes 55432):

```bash
# Never enable shell tracing while loading secrets.
set +x
set -a
source C:/Users/TANMAY/OneDrive/Desktop/maet/.env.backup.local
set +a

gh run list --repo tanmay-alpha/MAET --workflow db-backup.yml --status success --limit 5
# Set RUN_ID to the successful backup run's numeric ID.
RUN_ID='<run-id>'
docker exec maet-pg createdb -U postgres --template=template0 maet_restore
export RESTORE_DATABASE_URL='postgresql://postgres:postgres@host.docker.internal:55432/maet_restore?sslmode=disable'
bun --no-env-file run scripts/restore-backup.ts --run-id "$RUN_ID"

# Counts only; no user records or credentials are printed.
docker exec maet-pg psql -U postgres -d maet_restore -c \
  'SELECT count(*) FROM auth.users; SELECT count(*) FROM public.paper_accounts; SELECT count(*) FROM public.paper_orders; SELECT count(*) FROM public.paper_ledger_entries;'
unset BACKUP_PASSPHRASE RESTORE_DATABASE_URL
```

For an already-downloaded artifact, replace `--run-id "$RUN_ID"` with `--file /path/to/maet-....dump.gpg` after extracting the artifact ZIP. Download, decryption and restore errors exit nonzero. The script removes its decrypted archive/SQL and downloaded temporary files even on failure.

Restoration is a single transaction into an empty database. It creates `extensions` with `pgcrypto`/`uuid-ossp` and missing `anon`, `authenticated`, `service_role` **NOLOGIN** roles on vanilla Postgres, and restores the real `auth` schema/functions from the archive. On PostgreSQL 16 it comments only the PG17-only `transaction_timeout` header setting. Original object ownership/grants are retained in the backup but deliberately not applied to the isolated target (`--no-owner --no-privileges`); tables belong to the restore account, with RLS policies preserved. This is a recovery inspection database, not a replacement Supabase Auth service. Provision/review Supabase roles, permissions, extensions and Auth configuration separately before any reviewed cutover; do not point the app at this superuser-owned local restore.

The 2026-12-24 read-only production drill restored into local `maet-pg` PostgreSQL 16.16. Production/restored counts matched: `auth.users=1`, `public.users=1`, `paper_accounts=1`, `paper_orders=1`, `paper_ledger_entries=1`, `companies=2471`.

## Runbook: restoring the data stores

On 2026-11-09 both stores the Render service pointed at no longer existed (NXDOMAIN): `/api/ready` answered 503 with `database=false, redis=false`. They were restored on 2026-12-05 by provisioning new free resources through the Vercel Marketplace (`vercel install supabase`, `vercel install upstash/upstash-kv`), which also sets the Vercel env vars. To do it again:

1. **Supabase** (free project). Collect the project URL, anon key, service-role key, and the **Supavisor transaction pooler** URI (`postgresql://postgres.<ref>:<password>@aws-…pooler.supabase.com:6543/postgres`).
2. **Upstash Redis** (free). Collect the `rediss://` URL.
3. Put the values in the git-ignored `.env.production.local` (never committed, never printed).
4. Apply migrations as in [Production migrations](#production-migrations).
5. Render env vars: `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `SUPABASE_DB_URL` (transaction pooler, 6543), `UPSTASH_REDIS_URL`. Saving triggers a redeploy.
6. Vercel env (Production): `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`; redeploy production.
7. Supabase Auth → URL configuration: site URL `https://maet-pi.vercel.app` (sign-up confirmation and password-reset links return to it).
8. Verify: `bun run scripts/smoke-deploy.ts --sha <main sha>` → 6/6, then the browser journey (sign-up, sign-in, paper order, ledger, sign-out).

## Log of production observations

| When (UTC) | Observation | Source |
|---|---|---|
| 2026-11-06 → 11-09 | `getaddrinfo ENOTFOUND immense-swift-134371.upstash.io` | Render logs API |
| 2026-11-06 | Vercel status on `f535d0a`: `Deployment rate limited — retry in 24 hours` | GitHub commit statuses |
| 2026-11-06 22:40, 23:13, 23:18; 2026-11-09 19:12, 19:14 | `TypeError: Promise.withResolvers is not a function` on Node 20 (traced to `timerDeadline` during graceful shutdown) | Render logs API |
| 2026-11-09 18:46 | `/api/health` on `49dcad5`: degraded, database=false, redis=false, circuit open | `curl` |
| 2026-11-09 18:46 | `PostgresError (ENOTFOUND) tenant/user postgres.ztpbfmpfgmgmsitshzma not found` every 10 s | Render logs API |
| 2026-11-09 18:47 | `maet-pi.vercel.app` → `dpl_6vDkwVL6…`, commit `49dcad5` (synced) | Vercel API |
| 2026-11-09 19:07 | Preview with `src/vercel.json` → HTTP 500 on `/`; fixed preview `b33f1e5` → 200, `x-maet-build: b33f1e5…` | `vercel curl`, runtime logs |
| 2026-11-09 19:12:45 | Build for `dcfdda8`: `Using Node.js version 22.23.4` | Render logs API |
| 2026-11-09 19:18 | `/api/ready` on `dcfdda8`: HTTP 503, database=false, redis=false; `maet-pi.vercel.app` `x-maet-build: dcfdda8…`; `Verify Vercel Production` succeeded for `dcfdda8` | `curl`, GitHub Actions |
| 2026-11-19 11:15 | Smoke test on `f41bb87`: 4/6. Frontend revision, CORS, 401 auth boundary and quotes pass; readiness 503 and `companies.searchCompanies` 503 (data stores missing). The search query was HTTP 500 before database outages were mapped to 503 | `scripts/smoke-deploy.ts` |
| 2026-11-19 15:26 | Last production frontend build: `09dcbac`. Later production builds rejected: `Deployment rate limited — retry in 24 hours`, after preview builds from parallel PRs used up the Hobby quota. `Verify Vercel Production` failed for those commits, which is the intended signal. Previews became opt-in (`[preview]`) | Vercel API, GitHub commit statuses |
| 2026-11-19 15:40 | Backend `/api/health` reports `54be651` (latest `main`), still degraded on database/Redis | `curl` |
| 2026-12-05 | Data stores restored: new Supabase (`maet-db`) and Upstash Redis (`maet-redis`) via the Vercel Marketplace; 30/30 migrations applied through the session pooler; `verify:db` all checks pass; pooled Postgres and Redis `PING` reachable. Render env vars updated by the owner from the git-ignored `.env.render.local` | `apply-migrations.ts`, `verify-db-restore.ts` |
