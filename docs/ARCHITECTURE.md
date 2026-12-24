# MAET architecture

This document describes the system as the code on `main` (commit `ca8b1bb`) implements it. Every statement cites the file that implements it. Where the code is a deployment *intention* (for example `render.yaml`), that is stated: the repository cannot prove what a live environment is running.

Companion documents:

- [PAPER_TRADING_ENGINE.md](PAPER_TRADING_ENGINE.md): order lifecycle, fill writer, margin, ledger.
- [RESEARCH_ENGINE.md](RESEARCH_ENGINE.md): backtest runner, metrics, walk-forward.
- [DEPLOYMENT.md](DEPLOYMENT.md): production targets, release gates, the data-store restore runbook.

## 1. System context

```mermaid
flowchart LR
    User["Browser"]
    subgraph Vercel["Vercel"]
        FE["TanStack Start SSR app (src/)"]
        FEQ["Same-origin fallback routes src/routes/api.market.*"]
    end
    subgraph Render["Render: one free-plan web service"]
        API["Nitro/H3 server (server/)"]
        ORCH["In-process orchestrator: quote store, tick bus, order matcher, risk monitor, alerts, daily processor"]
    end
    PG[("Supabase PostgreSQL")]
    RD[("Redis via UPSTASH_REDIS_URL")]
    AO["Angel One SmartAPI REST + WebSocket"]
    YH["Yahoo Finance chart API (delayed)"]
    BQ[("BigQuery (optional, ingestion only)")]

    User --> FE
    FE -->|"REST, tRPC, SSE with Bearer JWT"| API
    FE -.->|"fallback when backend fails"| FEQ
    FEQ --> YH
    API --> ORCH
    API --> PG
    API --> RD
    ORCH --> AO
    API --> AO
    API --> YH
    API -.-> BQ
```

| Component | What the code does | Source |
|---|---|---|
| Frontend | React 19 + TanStack Start, built with Vite; the Nitro preset defaults to `vercel`. Vercel runs `bun run build` and serves `.vercel/output`. Routes are code-split by TanStack Start; chart components (lightweight-charts, recharts, MapLibre) are also lazy-loaded inside their routes, and React and lightweight-charts get their own vendor chunks. `bun run check:bundle` fails when the landing route's initial JS grows more than 10% over `scripts/bundle-budget.json`. | `src/vite.config.ts`, `vercel.json`, `scripts/check-bundle-budget.ts` |
| Frontend → backend | API origin comes from `VITE_API_URL` (`src/lib/api-url.ts`). tRPC calls go through a small custom fetch client, not `httpBatchLink`: queries are `GET /api/trpc/<path>?input=…`, mutations `POST`. `fetchTrpc` attaches `Authorization: Bearer …` only when the browser holds a session, so public procedures are sent without one; a 401 is retried once with a refreshed token and then surfaces as `AuthenticationError`, which the React Query default retry policy (`retryUnlessUnauthenticated`) does not retry. | `src/lib/trpc.ts`, `src/router.tsx` |
| Auth in the browser | `/login` signs in (`/auth/v1/token?grant_type=password`), signs up (`/auth/v1/signup`; no session is returned while the email awaits confirmation) and signs out: the access token is refreshed first if it has expired (5 s bound), the local session is cleared, then `/auth/v1/logout?scope=local` revokes it with that valid token. Email links (sign-up confirmation, magic link) return in the implicit flow with the session or an error in the URL fragment; the root route strips the fragment with `history.replace` before anything else, checks the token against `/auth/v1/user` and stores it, or shows the reason on `/login` (`src/lib/auth-fragment.ts`, `consumeAuthRedirect`) against Supabase Auth's REST API with the anon key; there is no supabase-js dependency. The session is stored as supabase-js v2 stores it (`sb-<project-ref>-auth-token`; the legacy `supabase.auth.token` shape is still read) and refreshed against `/auth/v1/token?grant_type=refresh_token` shortly before expiry, with single-flight refresh per refresh token; a refresh token GoTrue rejects (400/401) clears the session and flags it as expired. A refresh answer that arrives after a sign-out or another sign-in (tab generation or stored refresh token changed) is discarded: nothing is written or cleared and no token is returned. Without `VITE_SUPABASE_URL`/`VITE_SUPABASE_ANON_KEY` there is no fallback project and the UI says sign-in is not configured. Same-tab and cross-tab session changes notify `useSignedIn` (a `useSyncExternalStore`), which gates signed-in-only queries (paper account and its stream, alerts, watchlists, research workspace, market breadth and heatmap), and `clearQueriesOnSessionChange` clears the React Query cache whenever the signed-in user changes. | `src/lib/auth-token.ts`, `src/lib/auth-session.ts`, `src/routes/login.tsx`, `src/hooks/use-signed-in.ts`, `src/routes/__root.tsx` |
| Frontend market fallback | Public market fetches, candles included, go to the backend first (12 s timeout) and fall back to same-origin TanStack routes that import the server code directly (`fetchMarketEndpoint`, `fetchMarketCandles`). The Angel One session is only set by the backend orchestrator (`setAngelOneMarketSession` in `server/orchestrator.ts`; without it `getAngelOneMarketQuotes` returns nothing), so the same-origin quote route effectively serves delayed Yahoo quotes. | `src/lib/market-api.ts`, `src/routes/api.market.quotes.ts`, `server/data/sources/angelone/client.ts` |
| Backend | Nitro `node-server` preset; one Render web service on the free plan, `node .output/server/index.mjs`, health check `/api/health`. No worker services are declared. | `server/nitro.config.ts`, `render.yaml` |
| In-process workers | The Nitro plugin calls `startOrchestrator()` on boot and `stopOrchestrator()` on the `close` hook. | `server/plugins/orchestrator.ts`, `server/orchestrator.ts` |
| PostgreSQL | Drizzle over `postgres-js`; pool `max: 5`, `prepare: false` (transaction-pooler friendly), 10 s connect timeout. | `server/data/drizzle/client.ts` |
| Redis | `ioredis` singleton on `UPSTASH_REDIS_URL` (Redis protocol, not the Upstash REST API). Used for the Yahoo candle cache, the optional shared rate-limit store, the daily-processor lock and paper-notification pub/sub. It is **not** in the quote path. | `server/data/redis/client.ts`, `server/data/sources/yahoo.ts`, `server/middleware/rate-limit.ts`, `server/orchestrator.ts`, `server/api/paper/stream.get.ts` |
| Angel One | REST login + FULL quote snapshots, and the SmartAPI WebSocket feed (`wss://smartapisocket.angelone.in/smart-stream`) for one shared feed identity, `render-market-feed`. | `server/data/sources/angelone/client.ts`, `server/workers/angelone-ws.ts`, `server/orchestrator.ts` |
| Yahoo | Delayed fallback for quotes (`quality: "delayed"`), the source of historical candles, and of dividends and splits (`events=div,splits` on the v8 chart API). Every request has an 8 s deadline (`AbortSignal.timeout`, body included) and runs in one of 4 process-wide slots; at most `MAX_QUEUED_YAHOO_REQUESTS` (= `MAX_STREAM_SYMBOLS`, 150: one stream snapshot during an Angel One outage) wait for a slot, and further callers fail at once (`YahooOverloadedError`, 503 at the routes). A ticker Yahoo answers 404 for is refused without a request for 10 min (at most 1,000 remembered). | `server/data/sources/yahoo.ts` |
| BigQuery | Optional analytics sink of the ingestion engine; failures there do not block the Postgres write. | `server/data/bigquery/client.ts`, `server/workers/ingestion-engine/writers/write-coordinator.ts` |

### What runs inside the single web process

`startOrchestrator()` (`server/orchestrator.ts`) starts, in one Node process:

| Worker | Behaviour | Source |
|---|---|---|
| `quoteStore` | Latest tick per symbol, in memory, fed by the `tick` bus. | `server/domain/market/quote-store.ts` |
| `CandleWriter` | Aggregates one-minute bars in memory from ticks. | `server/workers/candle-writer.ts` |
| `MarketClockWorker` | Emits `market:phase` changes once per second. | `server/workers/market-clock.ts`, `server/domain/market/clock.ts` |
| `ScreenerRunner` | Subscribes to ticks; constructed without loaders, so it evaluates nothing persisted. | `server/workers/screener-runner.ts` |
| `OrderMatcherWorker` | Paper LIMIT/stop matching on ticks and the 2 s margin monitor. | `server/workers/order-matcher.ts` |
| `alertEvaluatorWorker` | Evaluates active alerts on ticks; alert symbols are re-subscribed every 10 s. | `server/workers/alert-evaluator.ts`, `server/orchestrator.ts` |
| `MarketDataMultiplexer` | Synthetic ticks only when `NODE_ENV !== "production"` and `ENABLE_MARKET_SIMULATOR=true`. | `server/domain/market/data-multiplexer.ts` |
| `AngelOneWorker` | Logs in (retry 15 s, fresh login daily at 08:30 IST), streams subscribed tokens. | `server/orchestrator.ts`, `server/workers/angelone-ws.ts` |
| Daily processor | Checked every 60 s; runs after 18:30 IST on trading days under a Redis `SET NX` lock. Company master, candles and quote snapshots, fundamentals, Yahoo corporate actions (Nifty 50, recorded in `ingestion_runs`), market-cap buckets, candle retention. | `server/orchestrator.ts`, `server/workers/daily-processor-schedule.ts`, `server/workers/daily-processor.ts` |

Also started by the web process: the strategy job runner (`server/plugins/strategy-jobs.ts`, unless `STRATEGY_JOBS_IN_PROCESS=false`), which executes queued backtests, sweeps and walk-forward runs. Not started by the web process: the strategy-evaluator loop (`bun run worker:evaluator`), and the technical-snapshot worker. The paper outbox publisher (`server/workers/paper-outbox-publisher.ts`) is started and stopped by the orchestrator (`server/orchestrator.ts`). See §9.

## 2. Request flows

### 2.1 A quote request

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant H as GET /api/market/quotes
    participant Q as quote-service loadQuotes
    participant S as quoteStore (memory)
    participant A as Angel One REST
    participant Y as Yahoo
    participant Bus as tick bus

    B->>H: symbols=RELIANCE,TCS and optional refresh=1
    H->>H: parseSymbols, max 50, MARKET_SYMBOL_PATTERN
    opt refresh=1
        H->>H: tryAuth, force only for signed-in callers
    end
    H->>Q: loadQuotes(symbols, force)
    Q->>S: freshStreamTick, Angel One tick that is session-live and younger than TTL
    alt symbol not streamed and cache missing or older than TTL
        Q->>A: getAngelOneMarketQuotes for catalogued NSE tokens
        A-->>Q: snapshots
        Q->>Bus: emit tick (also reaches the order matcher)
    end
    opt still no fresh quote
        Q->>Y: getQuote, coalesced per symbol
        Y-->>Q: quote with quality delayed
        Q->>Bus: emit tick
    end
    Q->>Q: sessionQuality relabels live to delayed outside OPEN or on a past IST date
    Q-->>H: quotes and per-symbol errors
    H-->>B: 200, cache-control max-age=5 s-maxage=10
```

Details (all `server/domain/market/quote-service.ts` unless noted):

- Cache TTL is 15 s while the phase is `OPEN`/`PRE_OPEN`, 30 min otherwise; the in-process cache holds at most 1,000 symbols with LRU eviction (`MAX_CACHED_QUOTES`).
- If Angel One REST fails the service logs a warning and falls through to Yahoo; if Yahoo fails, the last cached tick is returned, relabelled `stale` once older than the TTL.
- `sessionQuality` (`server/domain/market/quote-quality.ts`) is why a broker quote cached at 15:29 is served as `delayed` at 15:45.
- The response envelope (`buildQuotesPayload`) carries `source`, `delayed`, `marketPhase` and `errors`, so the UI never presents Yahoo data as live.
- Live streaming uses `GET /api/market/stream` (`server/api/market/stream.get.ts`): unauthenticated SSE, 100 connections per process and 20 per IP (`MARKET_STREAM_MAX_PER_IP`), at most `MAX_STREAM_SYMBOLS` symbols per connection. Only catalogued symbols stream (indices and the market symbol master: bundled NIFTY 50 plus the Angel One instrument master once loaded); unknown symbols are dropped from the request, and a request with none left answers 400. Initial snapshot from `loadQuotes`, then ticks coalesced per symbol and flushed every 200 ms. Each connection takes reference-counted `stream` subscriptions on the Angel One feed (`subscribeMarketSymbols` in `server/orchestrator.ts`); see §9 item 5 for the token budget.

#### Corporate actions (dividends and splits)

`GET /api/market/corporate-actions?symbol=` (`server/api/market/corporate-actions.get.ts`, with the same-origin fallback `src/routes/api.market.corporate-actions.ts`) returns every dividend and split Yahoo reports for the symbol, newest first, in the `CorporateActionsResponse` contract (`shared/types/corporate-actions.ts`). The backend route, like `GET /api/market/candles`, answers 400 `Unknown symbol` before any I/O unless the symbol is catalogued (`isCataloguedMarketSymbol` in `server/domain/market/symbol.ts`: indices plus the market symbol master, the same check the stream uses), so anonymous callers cannot make it fetch arbitrary tickers. The Vercel fallback routes keep the pattern check only: that process never loads the Angel One instrument master, so a catalogue check there would refuse every equity outside the NIFTY 50; Yahoo's 10 min unknown-ticker memory bounds them instead.

- `getCorporateActions` reads the full history in one request (`range=max&interval=1mo&events=div,splits`); `normalizeYahooCorporateActions` dates each event by its IST ex-date, reads the split ratio from `numerator`/`denominator` or the `splitRatio` string, drops malformed, 1:1 and duplicate rows, and orders the result. A dividend keeps Yahoo's amount and the response currency; `adjusted` marks amounts Yahoo restated: those before a later split or bonus, and those with more than three decimals, which is how Yahoo's restatement for a rights issue shows (it lists no rights events; BHARTIARTL's ₹2 of August 2020 arrives as 1.963142). The UI labels them "adjusted by provider"; the amount originally paid is not in the response (`server/data/sources/yahoo.ts`).
- Yahoo reports an NSE bonus issue as a split (a 1:1 bonus is `2:1`), so the UI labels these "Split/bonus" and shows the bonus reading next to the ratio; a ratio below 1 is a reverse split.
- `server/domain/market/corporate-action-service.ts` caches each symbol in process memory for 24 h (at most 500 symbols, oldest evicted), coalesces concurrent refreshes, and when a refresh fails serves the last good copy with `stale: true`; with no copy the route answers 503. Nothing is synthesised on failure.
- The stock page and the full chart place each event on the first bar that trades ex (`placeCorporateActions` in `src/components/trading/chart-corporate-actions.ts`): the bar of its IST ex-date, the weekly bar whose week contains it, or, if the ex-date had no session (an exchange holiday or weekend), the next bar; events before the first bar or after the last are dropped. They are drawn as lightweight-charts series markers (D below the bar, S above), with a hover tooltip naming the amount or ratio, the ex-date and the source. A "Dividends & splits" toggle sits in the chart toolbar (on by default on the stock page, off on the full chart); the stock page Overview also lists the last 10 events.
- Chart bars keep their UTC timestamps; `src/components/trading/chart-time.ts` prints the time axis and crosshair in IST (`Asia/Kolkata`), with a time of day only for intraday bars, so NSE's 03:45 UTC open reads 09:15. Paper fills and backtest trades are moved onto the bar that contains them (`snapTradeMarkersToBars`) before they are drawn; one before the first bar or after the last bar's period (a session the bars do not include yet) is not drawn.

### 2.2 A paper MARKET order, end to end

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser use-paper-account
    participant MW as rate-limit middleware
    participant T as tRPC paperTrading.placeOrder
    participant S as PaperTradingService
    participant QL as loadExecutionQuote
    participant DB as PostgreSQL

    B->>MW: POST /api/trpc/paperTrading.placeOrder, Bearer JWT, idempotencyKey
    MW->>MW: verify JWT against Supabase JWKS, take IP and user tokens
    MW->>T: request with event.context.auth
    T->>S: placeOrder(userId, command)
    S->>S: parseOrderTerms, prices normalised to 4 dp
    opt idempotencyKey present
        S->>DB: SERIALIZABLE tx, account FOR UPDATE, order by key FOR UPDATE
        DB-->>S: existing order with same terms returns the original result
    end
    S->>S: computePhase must be OPEN (09:15 to 15:30 IST, holidays closed)
    S->>QL: quote for exchange and symbol
    QL-->>S: streamed tick if same exchange and executable, else loadQuote
    S->>S: parseExecutionQuote, exchange match, evaluateExecutionQuote, fingerprint
    S->>DB: BEGIN ISOLATION LEVEL SERIALIZABLE
    S->>DB: ensureAccountForUpdate (creates account and INITIAL_CASH row if missing)
    S->>S: account must be ACTIVE, replay check again under the lock
    S->>DB: positions of current generation FOR UPDATE
    S->>DB: INSERT order PENDING
    S->>DB: applyFill: bracket relatives FOR UPDATE, then fill, order, position, account, 2 ledger rows, bracket exits, outbox
    S->>DB: INSERT PAPER_ORDER_ACCEPTED outbox event
    S->>DB: COMMIT
    alt SQLSTATE 40001 or 40P01
        S->>DB: retry whole transaction, at most 3 attempts, 20 ms then 50 ms
    end
    S-->>T: order, fill, account, position, idempotentReplay
    T-->>B: result, the hook invalidates paperTrading queries
```

Sources: `src/hooks/use-paper-account.ts`, `server/middleware/rate-limit.ts`, `server/api/trpc/auth.ts`, `server/api/trpc/routers/paper-trading.ts`, `server/modules/paper-trading/service.ts` (`placeMarketOrder`), `server/modules/paper-trading/execution-quote.ts`, `server/modules/paper-trading/fill-writer.ts` (`applyFill`), `server/modules/paper-trading/transaction-retry.ts`. The same service is also exposed as REST `POST /api/paper/orders` (`server/api/paper/orders.post.ts`); the frontend uses the tRPC route. A rejected MARKET fill throws inside the transaction, so the whole transaction rolls back and no order row remains.

### 2.3 A LIMIT order filled by the tick matcher

Placing a LIMIT order (`placeRestingOrder` in `server/modules/paper-trading/service.ts`) only inserts the order (`PENDING`, or `TRIGGER_PENDING` for a stop-limit), bumps the account version and writes outbox events, all under the account lock. Filling happens later:

```mermaid
sequenceDiagram
    autonumber
    participant WS as Angel One WebSocket
    participant Bus as tick bus
    participant M as OrderMatcherWorker
    participant R as PaperRiskMonitor
    participant TP as PaperTradingTickProcessor
    participant DB as PostgreSQL

    WS->>Bus: tick, exchange NSE, quality live
    Bus->>M: tick
    M->>M: evaluateExecutionQuote, drop delayed, stale, synthetic or older than 15 s
    M->>R: updateQuote(tick)
    M->>TP: processTick(tick)
    TP->>TP: liquidityCap = max(1, floor(0.1 x volume traded since previous tick)), 0 when nothing traded
    TP->>DB: SELECT working orders for exchange and symbol by placed_at, no locks
    loop each candidate, own SERIALIZABLE transaction
        TP->>DB: account FOR UPDATE, skip unless ACTIVE and unlocked
        TP->>DB: order FOR UPDATE, re-check status, generation, last quote fingerprint
        opt stop order still TRIGGER_PENDING
            TP->>DB: UPDATE status TRIGGERED when price crosses the stop
        end
        TP->>TP: LIMIT or stop-limit must be marketable at the tick price
        TP->>DB: positions FOR UPDATE, bracket exits capped at the open position
        TP->>DB: applyFill with min(remaining, liquidityCap, closable)
        TP->>DB: COMMIT, or keep the order working on a business rejection
    end
```

Source: `server/workers/order-matcher.ts`, `server/domain/market/matcher.ts`, `server/modules/paper-trading/tick-processor.ts`, `server/modules/paper-trading/volume-tracker.ts`. Any `tick` on the bus drives this path: WebSocket ticks, Angel One REST refreshes and (rejected as delayed) Yahoo quotes all emit one (`server/domain/market/quote-service.ts`).

### 2.4 A backtest run

Two entry points exist (`server/api/trpc/index.ts`):

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant V2 as tRPC backtestV2.run
    participant J as tRPC strategyBacktests.createJob
    participant DB as PostgreSQL
    participant W as strategy job runner (in-process)
    participant E as runBacktestV3

    B->>V2: symbol, timeframe, preset, risk
    V2->>DB: SELECT candles ORDER BY ts, at most MAX_BACKTEST_CANDLES + 1
    V2->>V2: presetToV3Definition, FIXED_BPS fees, NEXT_BAR_OPEN
    V2->>E: run synchronously inside the web request
    E-->>V2: trades, equity curve, metrics
    V2->>DB: INSERT backtest_runs
    V2-->>B: runId and result

    B->>J: saved strategy version, symbol, range
    J->>DB: INSERT strategy_backtest_jobs QUEUED under per-user advisory lock and cap
    J-->>B: job id
    W->>DB: claim oldest QUEUED job FOR UPDATE SKIP LOCKED, status RUNNING
    W->>DB: load version and candles
    W->>E: runBacktestV3
    E-->>W: result
    W->>DB: INSERT trades, equity points, performance snapshot, job COMPLETED with reproducibility_metadata
```

Sources: `server/api/trpc/routers/backtest-v2.ts`, `server/domain/backtest/preset-to-v3-adapter.ts`, `server/api/trpc/routers/strategy-backtests.ts`, `server/modules/strategy-jobs/repository.ts`, `server/workers/backtest-worker.ts`, `server/domain/strategy/runner-v3.ts`. The job runner in the web process (`server/modules/strategy-jobs/runner.ts`, started by `server/plugins/strategy-jobs.ts`) claims queued jobs one at a time; set `STRATEGY_JOBS_IN_PROCESS=false` and run `bun run worker:strategy-jobs` to move it to its own process. Details of the engine are in [RESEARCH_ENGINE.md](RESEARCH_ENGINE.md).

## 3. Module map

| Path | Responsibility |
|---|---|
| `server/api/` | Nitro file routes: `/api/market/*` (quotes, candles, corporate actions, companies, SSE stream), `/api/paper/*` (REST paper orders, positions, account, SSE), `/api/health`, and the tRPC entry `server/api/trpc/[trpc].ts` with routers in `server/api/trpc/routers/`. |
| `server/api/trpc/auth.ts`, `core.ts` | JWT verification; `publicProcedure`, `protectedProcedure`, `adminProcedure`; production error masking. |
| `server/middleware/` | `cors.ts` (allowlist), `rate-limit.ts` (token buckets), `z-body-limit.ts` (256 KiB declared body cap). |
| `server/domain/market/` | Market clock and phases, quote service and quality, symbol catalogue, candle service, corporate-action (dividend and split) cache, matcher entry. |
| `server/domain/strategy/` | Backtest runner (`runner-v3.ts`), indicator cache, AST evaluator, fee model, walk-forward, parameter sweep, plus research-only modules (portfolio engine, execution model, robustness, look-ahead detector). |
| `server/domain/backtest/` | Metric formulas (`risk-metrics.ts`) and the preset adapter. |
| `server/domain/data/`, `server/domain/fundamentals/` | Corporate-action adjustment; ratios and point-in-time fundamentals. |
| `server/domain/calculations/`, `screener/`, `technical/`, `analysis/`, `company/`, `portfolio/` | Calculator registry and batch runner, screener engine, technical indicators, stock scorecard, company detail, position reconciliation. |
| `server/modules/` | Feature services and repositories: `paper-trading/` (service, fill writer, tick processor, liquidation, risk monitor, outbox), `strategy-jobs/`, `strategy-definitions/`, `research-reports/` (run reports and comparisons), `alerts/`, `capabilities/`, `options/`, `peers/`, `screener-dsl/`, `market-breadth/`, `chart-workspaces/`, `trade-theses/`, `technical-snapshots/`, `data-quality/`, `demo/` (synthetic demo dataset and `MAET_DEMO_MODE`; seeded by `bun run seed:demo`). |
| `server/data/` | Clients and provider adapters: Drizzle, Redis, BigQuery, Angel One, Yahoo, NSE master and index constituents, Yahoo fundamentals. |
| `server/workers/` | In-process workers (Angel One WS, candle writer, market clock, order matcher, alert evaluator, daily processor), the backtest, sweep and walk-forward job functions run by the in-process strategy job runner, the standalone strategy evaluator, plus the ingestion engine. |
| `server/infra/` | Event bus, logger (pino with redaction), health probes, AES-256-GCM credential encryption, client-IP derivation, DB diagnostics, and graceful shutdown (`shutdown.ts`, registered by the orchestrator plugin and used for scheduled jobs). |
| `server/db/` | Drizzle `schema.ts`, numbered SQL migrations (0001–0030), seeds. |
| `server/scripts/` | Migration runner, DB connection check, backfills, test-wiring check. |
| `shared/` | Code used by both sides: `types/` (Zod market/order contracts and the execution-quote policy), `domain/paper-trading/` (pure execution, margin, reconciliation), `domain/costs/` (Indian equity charges), `indicators/` (canonical indicators), `strategy/` (strategy AST and schemas), `screener/`, `research/` (chart workspace and thesis contracts), `symbols/` (NIFTY 50 catalogue, NSE holidays). |
| `src/` | `routes/` (pages and same-origin market routes), `components/`, `hooks/` (React Query adapters), `lib/` (tRPC client, market API, token refresh, paper SSE client), `store/`. |

## 4. Data model

Tables live in `server/db/schema.ts`; constraints that only exist in SQL are cited from the migration.

### Paper trading

| Table | Purpose | Invariants enforced by the database |
|---|---|---|
| `paper_accounts` | One row per user: `cash_balance`, `initial_cash`, `realized_pnl`, `allocated_margin`, `maintenance_margin`, `status` (`ACTIVE`, `LIQUIDATION_PENDING`, `LIQUIDATED`), `generation`, `version`. | Primary key `user_id`, so the row is a natural per-user lock. |
| `paper_orders` | Every order with type, status, prices, `filled_qty`, `parent_order_id` (bracket), quote provenance, `last_quote_fingerprint`, `generation`. | Partial unique index on `(user_id, generation, idempotency_key)` where the key is not null (`0023b_paper_stop_market_and_ledger_backfill.sql`). |
| `paper_positions` | Open position per symbol and exchange: unsigned `total_shares` plus `side` (`LONG`/`SHORT`), average entry price, margin locked. | Unique `(user_id, generation, symbol, exchange)`; `side IN ('LONG','SHORT')` (`0020_position_side_column.sql`). |
| `paper_fills` | Append-only execution record with reference price, fill price, slippage, fees, realised P&L, quote source/quality/timestamp/fingerprint, `execution_sequence`. | Unique `(order_id, execution_sequence)` and `(order_id, quote_fingerprint)`; `quantity > 0` (`0011_backend_paper_trading_consolidation.sql`); UPDATE/DELETE blocked by trigger (`0012_enforce_paper_history_immutability.sql`). |
| `paper_ledger_entries` | Append-only cash ledger: `INITIAL_CASH`, `TRADE_REALIZED_PNL`, `EXECUTION_FEE`. | Unique `(user_id, generation, source_type, source_id, entry_type)`; immutable by trigger (`0012`). |
| `paper_outbox_events` | Transactional outbox of account/order/position events. | Written in the same transaction as the state change. |
| `paper_portfolio_snapshots` | Daily equity snapshot per account generation (migration `0027`): cash, positions value, realised/unrealised P&L, fees, price sources, `stale_prices`, `is_final`. Written after each NSE close by `server/plugins/paper-portfolio-snapshots.ts` (whose minute tick is skipped while the database circuit is open, `isDatabaseAvailable()`) and on demand by `paperTrading.portfolioAnalytics`. | Unique `(user_id, generation, snapshot_date)`; a final row is only rewritten to replace stale prices (PAPER_TRADING_ENGINE §14). |

The account `generation` implements reset: every query filters by it, and a reset increments it (`server/modules/paper-trading/service.ts` `resetAccount`). Older tables `paper_ledgers`, `paper_margin_logs`, `portfolio_snapshots`, `orders`, `fills` and `idempotency` remain in the schema but are not used by the paper engine.

### Market and research data

| Table | Purpose / key |
|---|---|
| `companies`, `company_identifiers` | Company master; unique symbol; unique `(identifier_type, identifier_value)`. |
| `candles` | OHLCV, primary key `(symbol, timeframe, ts)`; written by the candle service, the daily processor and the ingestion engine's daily pipeline (`server/domain/market/candle-service.ts`, `server/workers/daily-processor.ts`, `server/workers/ingestion-engine/pipelines/daily-pipeline.ts`). All three store Yahoo bars under the canonical symbol with the provider's bar timestamp unchanged (NSE daily bars: 09:15 IST session open, `03:45Z`) and `source = 'yahoo'`, so they upsert the same key. The ingestion pipeline writes only bars that pass validation (positive prices, `low <= open, close <= high`, integer volume `>= 0`, timestamp between 1990 and now, one bar per symbol and instant). |
| `price_daily` | Legacy, no longer written. The ingestion engine used to write daily bars here, where no chart, screener, breadth or backtest read them. The table remains only for the row count in `/health/detailed` and `ingestion.getInventory`, and for the data-quality check (`server/modules/data-quality/`), which reports leftover rows newer than the latest `1d` candle. |
| `financial_statements`, `fundamentals`, `corporate_actions`, `universe_membership` | Fundamentals with point-in-time columns, corporate events, index membership windows (`0022_p2_research_engine.sql`). `financial_statements.period_date` is the provider's fiscal period end. Neither Yahoo nor the NSE quote page supplies a filing or announcement date, so `fundamentals.filing_date` and `available_from` stay null; the daily processor writes both sources' ratios as `period_type = 'snapshot'` rows dated at the observation time. Before this, NSE rows were labelled `quarterly` with `period_date` = sync time; the database that held them was deleted (see the restore runbook in DEPLOYMENT.md), so no relabelling migration exists. `corporate_actions` holds Yahoo dividends and splits for the Nifty 50, upserted on the unique `(symbol, action_type, ex_date)` (`0030_corporate_actions_identity.sql`) by the daily processor and the admin `ingestion.triggerCorporateActions` (`server/modules/corporate-actions/`); backtests list them as warnings and never apply them ([RESEARCH_ENGINE.md §7](RESEARCH_ENGINE.md#7-corporate-actions)). |
| `technical_snapshots` | Cached canonical indicator snapshots, unique `(symbol, exchange, timeframe)`. |
| `backtest_runs` | Results of synchronous `backtestV2.run`: the newest 50 per user (older rows are deleted in the insert's transaction) with the equity curve downsampled to about 1,000 points (`server/modules/backtest/run-store.ts`). |
| `strategy_definitions`, `strategy_versions` | Strategy Lab drafts and immutable versions, unique `(strategy_id, version_number)` and `(strategy_id, definition_hash)`. |
| `strategy_backtest_jobs`, `strategy_backtest_trades`, `strategy_equity_points`, `strategy_performance_snapshots` | Queued backtest jobs (`QUEUED`/`RUNNING`/`COMPLETED`/`FAILED`/`CANCELLED` check in `0016_strategy_lab.sql`) and their results. |
| `strategy_parameter_sweeps`, `strategy_sweep_results`, `strategy_walk_forward_runs`, `strategy_walk_forward_windows` | Optimisation jobs. |
| `strategy_deployments`, `strategy_signal_events`, `strategy_execution_decisions` | Deployed strategies and their signals (unique `(deployment_id, fingerprint)`). |
| `option_contracts`, `option_quote_snapshots`, `option_greek_snapshots` | Options data (`0017_options_market_data.sql`). |
| `ingestion_runs`, `dead_letter_queue` | Ingestion bookkeeping; the admin reliability section of `/admin/data-quality` reads them (`server/modules/data-quality/`). The daily pipeline records bars refused by validation in `ingestion_runs.metadata.recordsRejected`. |
| `source_audit`, `anomaly_flags` | Audit tables from `0004_quality_audit_tables.sql` with no writer configured: nothing inserts rows, so no page reads them. Market-data quality (`/data-quality`) is computed from `candles`, `quote_snapshots`, `fundamentals` and `corporate_actions` instead. |

## 5. Deployment and CI

- **Backend.** `render.yaml`: build `cd .. && bun install && cd server && bun run build`, start `node .output/server/index.mjs`, Node 22 (CI boots the built bundle on Node 22), liveness `/api/health`; build filter covers `server/**`, `shared/**`, `package.json`, `bun.lock`, `render.yaml`, `tsconfig.json`.
- **Frontend.** `vercel.json` with `bun run build`; security headers (`X-Frame-Options: DENY`, `nosniff`, CSP `frame-ancestors 'none'`) are set in `src/vite.config.ts`.
- **CI** (`.github/workflows/ci.yml`, Bun 1.3.14, frozen lockfile): `validate` runs typecheck, lint, `check:test-wiring` and `test:unit`; `paper-trading-integration`, `paper-trading-concurrency` and `advanced-features` each run against a `postgres:16` service with `NODE_ENV=test`, `BUN_TEST=1`; frontend and backend builds depend on all four, and the frontend build is followed by `check:bundle`. The paper integration suites migrate their database themselves (`applyMigrations` imported in `server/modules/paper-trading/engine-integrity.integration.test.ts`); `test:advanced` starts with `test:db-migrate` (`package.json`).
- **Deploy verification.** Neither workflow deploys; Render and Vercel deploy `main` themselves. `.github/workflows/deploy-render.yml` builds the backend, polls production `/api/ready` for up to 15 minutes until it answers 200 with the pushed commit SHA and `status: "ok"`, then runs `scripts/smoke-deploy.ts --backend-only`. `.github/workflows/verify-vercel.yml` polls `https://maet-pi.vercel.app/` until the `x-maet-build` response header equals the pushed SHA. Details in [DEPLOYMENT.md](DEPLOYMENT.md).
- **Migrations.** `server/scripts/apply-migrations.ts` targets `MIGRATION_DATABASE_URL`, or `TEST_DATABASE_URL` only when `NODE_ENV=test`. Files run in lexicographic order; each file and its `_applied_migrations` row commit in one transaction; there is no checksum of applied files. Neither Render nor CI applies production migrations.
- **Database checks.** `bun run check:db` (`server/scripts/check-db-connection.ts`) is a connectivity check using `.env`. `bun run verify:db` (`server/scripts/verify-db-restore.ts`) is the read-only post-restore verifier. It opens the session with `default_transaction_read_only=on`, runs every check in a `READ ONLY` transaction (one savepoint per check, statement timeout) and always rolls back. Checks: connectivity, migration history, the schema against the Drizzle tables, key-table row counts, paper invariants (cash = initial cash + Σ non-`INITIAL_CASH` ledger amounts per account generation, no fill on another user's or generation's order, no position with `total_shares <= 0`) and RLS enabled on `paper_*` tables. It reads `SUPABASE_DB_URL`/`DATABASE_URL` or `--url-env`, never `.env`; exit codes 0 pass, 1 failure, 2 cannot connect, 3 usage error.

## 6. Health and observability

| Surface | Behaviour | Source |
|---|---|---|
| `GET /api/health` | Always HTTP 200 (so a provider outage does not make Render restart the instance), `Cache-Control: no-store`. Body: `status` `ok` or `degraded`, uptime, version (`GIT_SHA`, `RENDER_GIT_COMMIT` or `VERCEL_GIT_COMMIT_SHA`), checks `database` (`select 1`), `redis` (`PING`), `orchestrator`, `marketData`. Probes time out after 2 s and are cached for 10 s. | `server/api/health.get.ts`, `server/infra/health.ts` |
| `GET /api/ready` | Readiness: the same body as `/api/health`, but HTTP 503 unless every check passes. Release gates and the smoke test use it. | `server/api/ready.get.ts` |
| `GET /health/detailed` | Admin JWT required; row counts, dead-letter-queue stats, last 5 ingestion runs and source staleness. | `server/routes/health/detailed.get.ts` |
| Capabilities | Feature readiness from `FEATURE_*` flags plus a 30 s cached table-existence check; `capabilities.get` also returns `demoMode` (`MAET_DEMO_MODE=1`) for API consumers. The frontend's demo banner is a separate build-time flag (`VITE_MAET_DEMO_MODE=1`); a demo deployment sets both. Quote labels never depend on either flag: they state each quote's own source (simulated → "Synthetic demo data · not market data", Yahoo → "Yahoo · delayed"). | `server/modules/capabilities/readiness.ts`, `server/modules/demo/mode.ts`, `src/components/demo/demo-mode.ts`, `src/lib/quote-source.ts` |
| Demo quote reads | With `MAET_DEMO_MODE=1`, public quote reads use persisted `simulated` snapshots only for companies marked `synthetic-demo`. They retain the observation timestamp and synthetic quality; they never enter the live tick bus or relax paper execution policy. Other symbols still use real providers. Screener fallback prices use the canonical source/as-of header or per-row provenance column, with explicit synthetic/delayed labels and stale tags; reachable public quotes take precedence. Numeric price cells contain only the number in the header's unit. | `server/modules/demo/quotes.ts`, `server/domain/market/quote-service.ts`, `src/lib/screener-format.ts`, `src/routes/_app.screener.tsx` |
| Logging | pino, `info` in production; redacts password, TOTP secret, API key and authorization/cookie/idempotency headers. | `server/infra/logger.ts` |
| tRPC errors | Internal errors are logged with path, code, cause chain and SQLSTATE; Drizzle query errors log the parameterised SQL but never bound parameters or procedure input. | `server/api/trpc/core.ts` (`reportTrpcError`) |

There is no metrics exporter or tracing; observability is logs plus the health endpoints.

## 7. Security model

**Authentication.** `server/api/trpc/auth.ts` verifies Supabase access tokens with `jose` (`createRemoteJWKSet` on `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`, issuer `<SUPABASE_URL>/auth/v1`, audience `authenticated`, 5 s clock tolerance). The user id is the `sub` claim; the admin role comes only from server-controlled `app_metadata.role`, never `user_metadata`. `requireAuth` returns 401 for missing/invalid tokens and 503 when the JWKS endpoint is unreachable on a cold cache. `protectedProcedure` requires `ctx.userId`, `adminProcedure` additionally `role === "admin"` (`server/api/trpc/core.ts`).

**Authorisation in the API.** Every paper repository query filters by the authenticated `userId` (`server/modules/paper-trading/postgres-repository.ts`); strategy and workspace repositories check ownership (tested in `server/modules/workspace/tenant-isolation.integration.test.ts`).

**Row-level security.** Migrations enable RLS as defence in depth for clients that talk to Supabase directly:

- Market/reference tables: public `SELECT`, writes revoked from `anon`/`authenticated` (`0009_financial_integrity_rls.sql`, `0010_remove_legacy_permissive_policies.sql`).
- Paper tables: owner-only `SELECT` (`auth.uid() = user_id`), all writes revoked from `authenticated` and everything from `anon`; the outbox is service-role only (`0011_backend_paper_trading_consolidation.sql`).
- Fills and ledger are append-only by trigger (SQLSTATE `55000`); the only escape hatch is the session setting `maet.allow_history_mutation = 'true'` (`0012`).
- Alerts and backtest presets: owner policies; technical snapshots and universe membership: no client access (`0026_rls_hardening.sql`).
- User-owned tables whose owner policies allowed writes (strategy lab tables, alerts, workspaces, chart workspaces, trade theses and the other tables from `0013`, `0015`, `0016` and `0026`): owner-only `SELECT`, writes revoked from `authenticated` and everything from `anon` (`0028_client_read_only_owner_tables.sql`), so per-user caps enforced by the API cannot be bypassed through PostgREST.
- Trade thesis child tables (`thesis_signals`, `thesis_snapshots`, `thesis_order_links`) have no `user_id`: owner-only `SELECT` through the parent `trade_theses.user_id = auth.uid()`, writes revoked from `authenticated` and everything from `anon` (`0029_thesis_child_owner_policies.sql`). Before 0029 they had RLS enabled with no policies, so clients could read nothing.

The backend connects with whatever credentials its connection string carries (`server/data/drizzle/client.ts`); it does not `SET ROLE` or forward the user's JWT to Postgres. Whether that role bypasses RLS is a property of the deployed database, not of this repository, so API-level filtering is the primary control.

**Rate limiting** (`server/middleware/rate-limit.ts`). Token buckets on `/api/trpc*`, `/api/market/*` and `/api/paper/*` (SSE `/stream` paths and `OPTIONS` excluded): per IP 300 tokens refilling 5/s, and per verified user 120 refilling 2/s. Refill is $\min(C,\ t + \Delta t \cdot r)$; a request needs one token; denial is 429 with `Retry-After`. The store is in-memory (LRU, 50,000 keys) by default; `RATE_LIMIT_STORE=redis` uses an atomic Lua script and falls back to memory if Redis is not ready. tRPC batching is disabled to prevent request amplification, and each tRPC request has a 30 s timeout (`server/api/trpc/[trpc].ts`).

**Client IP trust model** (`server/infra/client-ip.ts`, used by the rate limiter and the stream's per-IP cap). Render serves every service through Cloudflare, which sets `cf-connecting-ip` and `true-client-ip` to the address it accepted the connection from, overwriting any client value; Render's proxy only appends to `X-Forwarded-For`, so on Render the chain is `<client-supplied entries…>, <client>, <Cloudflare edge>, <Render proxy>` ([Render community](https://community.render.com/t/accessing-client-ips-in-a-node-express-app/36282), observed headers in [arcjet-js#3899](https://github.com/arcjet/arcjet-js/issues/3899)). The real client is therefore neither the leftmost entry (client-controlled) nor the rightmost (Render's internal hop). Precedence: `cf-connecting-ip`, `true-client-ip`, then the `X-Forwarded-For` entry appended by the outermost trusted proxy (`TRUSTED_PROXY_HOPS` from the right, default 0 = `X-Forwarded-For` ignored; a shorter chain is ignored too), then the socket; IPv6 is grouped by /64. The two edge headers are trusted only because the origin is reachable through Cloudflare alone; a deployment without such an edge in front would let clients choose them.

**Error masking.** In production the tRPC error formatter replaces `INTERNAL_SERVER_ERROR` messages with `"Internal server error"` and strips stacks for all errors; deliberate errors (`BAD_REQUEST`, `CONFLICT`, …) keep their message (`server/api/trpc/core.ts`). The paper REST handler maps domain errors to 400/401/404/409/423 and everything else to a generic 500 (`toPaperHttpError` in `server/api/paper/orders.post.ts`). The same-origin market routes (`src/routes/api.market.*.ts`) validate symbol shape like the backend (`isMarketSymbol`: `MARKET_SYMBOL_PATTERN`, at most 30 characters; the backend's candle and corporate-action routes also require a catalogued symbol, §2) and answer upstream failures with a fixed message and 503. This masking is not global: `server/routes/health/detailed.get.ts` returns caught error messages.

**Other controls.** CORS exact-origin allowlist from `FRONTEND_ORIGIN` (`server/middleware/cors.ts`); declared request bodies over 256 KiB get 413 (`server/middleware/z-body-limit.ts`); broker credentials are encrypted with AES-256-GCM (`server/infra/encryption.ts`); no code path sends orders to a broker.

## 8. Failure behaviour

| Dependency down | Behaviour | Source |
|---|---|---|
| PostgreSQL | `/api/health` reports `degraded` (still 200). A circuit breaker (`server/data/drizzle/availability.ts`) opens on connection-class errors (or 3 consecutive probe timeouts) for 30 s, then admits one half-open trial; while open, DB-first reads (candles, company detail, screener companies) skip straight to their Yahoo/NSE fallbacks instead of waiting out the 10 s connect timeout. Quotes keep working (no DB in that path). Paper and strategy operations fail: every tRPC procedure whose failure is (or wraps, via `cause`) a connection-class error or `DatabaseUnavailableError` answers 503 `SERVICE_UNAVAILABLE` "Database temporarily unavailable" (`mapDatabaseOutage` in `server/api/trpc/core.ts`); other database errors stay a masked 500. There is no in-memory paper fallback. | `server/infra/health.ts`, `server/data/drizzle/availability.ts`, `server/domain/market/candle-service.ts`, `server/api/trpc/core.ts` |
| Redis | The shared client fails fast (no offline queue, 1 s command and 5 s socket timeouts) and helpers return their fallback immediately when it is not `ready`: candle cache reads miss and writes are skipped; the optional Redis rate-limit store falls back to memory; the daily-processor lock falls back to an in-process lock (no cross-instance guard); the paper SSE stream answers 503 and the UI keeps polling. | `server/data/redis/client.ts`, `server/middleware/rate-limit.ts`, `server/orchestrator.ts`, `server/api/paper/stream.get.ts`, `src/hooks/use-paper-account.ts` |
| Angel One REST | Warning logged, Yahoo used per symbol; quotes become `delayed`, so paper MARKET orders are refused (execution policy). | `server/domain/market/quote-service.ts`, `shared/types/market.ts` |
| Angel One session rejected / WebSocket lost | Session cleared and re-login with backoff from 1 s doubling to 60 s; WebSocket reconnect `min(30 s, 500 ms × 2^n)`, 10 attempts. | `server/data/sources/angelone/client.ts`, `server/workers/angelone-ws.ts`, `server/workers/relogin-backoff.ts` |
| Yahoo | 3 attempts with jittered backoff (not after a timeout, a full queue or a 4xx); then the last cached quote (marked `stale` when old) or a per-symbol error. Corporate actions serve the last good copy marked `stale`, or 503 when none was cached. | `server/data/sources/yahoo.ts`, `server/domain/market/quote-service.ts`, `server/domain/market/corporate-action-service.ts` |

## 9. Known gaps and risks

1. **Paper events are best-effort realtime.** The outbox publisher (`server/workers/paper-outbox-publisher.ts`, started by `server/orchestrator.ts`) claims a batch with `FOR UPDATE SKIP LOCKED`, publishes to Redis and marks it `PUBLISHED` in one transaction (at-least-once). It polls every 1 s while Redis is up and does nothing while it is not; a failing event backs off (2^n s, max 300 s) with no dead-letter state. One Redis subscriber per process (`server/modules/paper-trading/stream-hub.ts`) fans out to SSE connections; the UI still polls as a fallback (`src/hooks/use-paper-account.ts`).
2. **Research jobs share the web process.** Queued backtests, sweeps and walk-forward runs execute inside the web service (`server/plugins/strategy-jobs.ts`): one job at a time, yielding to the event loop after every backtest, with a per-job time budget (`STRATEGY_JOB_TIME_BUDGET_MS`, default 15 min) and a per-job bar cap (`MAX_JOB_CANDLES`, default 50,000); stale `RUNNING` jobs are requeued, or failed once older than 6 h. A single backtest still runs in one block (about 80 ms for 20,000 intraday bars on a dev machine, longer on Render's free CPU), and on the free plan an idle service sleeps, so queued jobs wait until it wakes. Strategy deployments are still not evaluated: the evaluator runs only as `bun run worker:evaluator`.
3. **CPU work in the web process.** `backtestV2.run` executes the backtest synchronously inside the request (`server/api/trpc/routers/backtest-v2.ts`), on the same event loop as tick matching and SSE.
4. **Single-instance state.** Quote cache, quote store, volume tracker, risk-monitor marks, rate-limit buckets (memory store) and paper stream slots live in process memory (`server/domain/market/quote-service.ts`, `server/modules/paper-trading/volume-tracker.ts`, `server/modules/paper-trading/risk-monitor.ts`, `server/modules/paper-trading/stream-slots.ts`). A second instance would duplicate matching work (still safe, see the paper doc) and split rate limits.
5. **The feed covers subscribed NSE symbols only.** The WebSocket subscribes exchange type 1 (NSE cash) (`server/workers/angelone-ws.ts`). Subscriptions come from paper interest (working orders and open positions across current generations, `server/modules/paper-trading/interest-subscriptions.ts`, capped at 150, working orders first), active alerts, and open market SSE connections. One Angel One WebSocket session takes at most 1,000 token subscriptions (`ANGEL_ONE_MAX_TOKENS_PER_SESSION`; SmartAPI rejects more with E1002), so `activeAngelTokens` in `server/orchestrator.ts` fills that budget in priority order: paper, then alerts, then stream viewers in first-subscription order; the worker also never sends more. A viewer whose symbol misses the budget keeps the REST quote poll. Per tick, the alert evaluator only queries the database for symbols with an active alert, and the order matcher only for symbols with a working order (both from in-memory sets refreshed by the reconcilers). BSE symbols get no ticks, and an account in `LIQUIDATION_PENDING` is only re-evaluated once its positions receive a tick.
6. **Database URL precedence.** `TEST_DATABASE_URL` is honoured only in test runs; otherwise `getDb()` uses `SUPABASE_DB_URL`, then `DATABASE_URL`, then `POSTGRES_URL` (`server/data/drizzle/client.ts`).
7. **Shutdown.** Nitro's `close` hook runs a bounded graceful shutdown (`server/infra/shutdown.ts`, 20 s cap): registered scheduled jobs (portfolio snapshots) stop first, then the matcher, outbox publisher, subscriptions and job runners, then Redis and the stream subscriber, then the database pool. A failing step does not block later ones.

## 10. World Monitor

`src/routes/_app.world.tsx` is a public research view. `shared/world/contracts.ts` defines normalised events, macro observations and per-source freshness. The public Nitro endpoints `/api/world/events`, `/api/world/news` and `/api/world/macro` use adapters and in-memory TTL caches in `server/modules/world/`; they share the global CORS middleware and the per-IP API rate limiter with `/api/market/*`. Refreshes are request-driven, coalesced and bounded (8 s timeout, capped response size); a failed refresh preserves the last good payload with its original `fetchedAt` and `stale: true`. No Redis, database or idle refresh scheduler is required.

USGS supplies M4.5+ day earthquakes; NASA EONET supplies open events from the last seven days. GDELT DOC supplies English market-relevant headline metadata (sanctions, oil supply, shipping lanes, central-bank rates, export bans, conflict) and original links, not article bodies. Each query is attempted at most once per fifteen minutes, including failures, with requests started at least five seconds apart. Because six spaced queries take at least 25 s, `/api/world/news` answers as soon as the first due query settles and lets the rest finish in the queue; the page polls news every two minutes, so a cold start fills in without extra upstream calls. World Bank supplies the latest non-null annual GDP growth (`NY.GDP.MKTP.KD.ZG`) and CPI inflation (`FP.CPI.TOTL.ZG`) for India, the US, China, Euro area, Japan and the UK; each value retains its own observation year and the cache lasts 24 hours.

Render's egress cannot reach NASA EONET (`fetch failed (ETIMEDOUT)`) or GDELT (`Upstream request timed out`), while USGS and World Bank work; both blocked hosts send `Access-Control-Allow-Origin: *` and answer browsers, and the page CSP's `connect-src https:` already admits them. When `/api/world/events` reports EONET, or `/api/world/news` reports GDELT, as `stale` with none of its events, `src/hooks/use-world-browser-fallback.ts` fetches that source from the browser and parses it with the same normalisers the server uses (`shared/world/normalize.ts`, URLs and topics in `shared/world/upstreams.ts`). The results merge into the feed, map and exposure list exactly like server data, and the panel footer reads e.g. `NASA EONET · fetched by your browser · updated HH:MM IST`. Each source gets one automatic browser attempt per page load (25 s timeout) plus Retry; GDELT is asked once with a single OR of eleven market terms covering every server topic and `maxrecords=50` (GDELT rejects the OR of all seventeen server terms as too long), and Retry keeps GDELT's five-second gap from the previous browser request. If the browser attempt fails too, the server's error line stays.

The pure, deterministic `shared/world/exposure-rules.ts` matcher returns the exact matched explanation, Indian sectors and NSE watch symbols. Rules are data: a region (bounding box, event country or geographic headline terms), event categories and optional topic keywords. The current set covers Bay of Bengal and Arabian Sea storms, Taiwan chip production, Gulf oil logistics, the Red Sea route, Russian crude trade, and RBI and Federal Reserve rate decisions. Exposure hints are not predictions, trading signals or verified company-level impacts. GDELT publisher country is not event geography; unlocated headlines remain in the feed and exposure list, never invented map points. Tests validate rule symbols against the shipped NSE universe and cover inclusive geographic boundaries and case-insensitive keyword matching.

`src/components/world/world-map.tsx` is loaded only on the world route in a browser. MapLibre GL (BSD-3-Clause) renders category circles over the keyless OpenFreeMap dark basemap, retaining its attribution; source coordinates and reported magnitudes drive circles, and selecting feed rows focuses located events. Mobile uses a 260 px map and stacked exposure rows. TradingView's official ticker-tape embed retains attribution and provides display-only global markets; its prices never enter MAET rules or calculations. If the script or WebGL is unavailable the page keeps source-linked feed and tabular research usable.

Source references: [USGS earthquake feeds](https://earthquake.usgs.gov/earthquakes/feed/), [NASA EONET](https://eonet.gsfc.nasa.gov/docs/v3), [GDELT DOC](https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/), [World Bank indicators](https://datahelpdesk.worldbank.org/knowledgebase/articles/889392), [OpenFreeMap attribution](https://openfreemap.org/), [TradingView ticker tape](https://www.tradingview.com/widget-docs/widgets/tickers/ticker-tape/). GDELT metadata links out to publishers; it does not grant rights to republish linked articles. World Bank indicator reuse follows its CC BY 4.0 dataset terms, with source attribution retained.
