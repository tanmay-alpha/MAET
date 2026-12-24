<div align="center">

# 📈 MAET

### Market Analytics & Execution Terminal

**A research and paper-trading terminal for Indian equities (NSE & BSE): screen, chart, backtest, stress-test and paper-trade with statutory Indian costs, without a single real-money order.**

[![CI Validation Workflow](https://github.com/tanmay-alpha/MAET/actions/workflows/ci.yml/badge.svg)](https://github.com/tanmay-alpha/MAET/actions/workflows/ci.yml)
[![Live demo](https://img.shields.io/badge/live%20demo-maet--pi.vercel.app-000000?logo=vercel&logoColor=white)](https://maet-pi.vercel.app)
[![API health](https://img.shields.io/badge/API-%2Fapi%2Fhealth-46E3B7?logo=render&logoColor=white)](https://maet.onrender.com/api/health)

[![TypeScript](https://img.shields.io/badge/TypeScript-5.8-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Bun](https://img.shields.io/badge/Bun-1.3.14-000000?logo=bun&logoColor=white)](https://bun.sh/)
[![React](https://img.shields.io/badge/React-19-61DAFB?logo=react&logoColor=black)](https://react.dev/)
[![TanStack Start](https://img.shields.io/badge/TanStack-Start-FF4154?logo=reactquery&logoColor=white)](https://tanstack.com/start)
[![tRPC](https://img.shields.io/badge/tRPC-11-2596BE?logo=trpc&logoColor=white)](https://trpc.io/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind-4-06B6D4?logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![PostgreSQL](https://img.shields.io/badge/PostgreSQL-Supabase-3FCF8E?logo=supabase&logoColor=white)](https://supabase.com/)
[![Redis](https://img.shields.io/badge/Redis-Upstash-DC382D?logo=redis&logoColor=white)](https://upstash.com/)
[![Drizzle](https://img.shields.io/badge/ORM-Drizzle-C5F74F?logo=drizzle&logoColor=black)](https://orm.drizzle.team/)
[![Playwright](https://img.shields.io/badge/E2E-Playwright-2EAD33?logo=playwright&logoColor=white)](https://playwright.dev/)

**[Live app](https://maet-pi.vercel.app)** · **[API liveness](https://maet.onrender.com/api/health)** · **[API readiness](https://maet.onrender.com/api/ready)** · **[Architecture](docs/ARCHITECTURE.md)** · **[Paper engine](docs/PAPER_TRADING_ENGINE.md)** · **[Research engine](docs/RESEARCH_ENGINE.md)** · **[Deployment](docs/DEPLOYMENT.md)**

</div>

> [!IMPORTANT]
> MAET is a **research and simulation** product. No code path sends an order to a broker, nothing here is investment advice, and every price on screen carries its source and delay. Fills only happen against fresh, live quotes, and the UI says so when it cannot get one.

> [!NOTE]
> The backend runs on Render's free plan, which sleeps when idle: the first request after a quiet period can take a while as the instance wakes. Every response from the frontend carries `x-maet-build: <commit>`, and `/api/health` reports the backend commit, so you can always see which revision you are looking at.

---

## 📚 Table of contents

- [What MAET is](#-what-maet-is)
- [Feature tour](#-feature-tour)
  - [Research](#research)
  - [Paper trading](#paper-trading)
  - [Strategy Lab](#strategy-lab)
  - [Options and the Payoff Lab](#options-and-the-payoff-lab)
  - [World Monitor](#world-monitor)
  - [Data quality](#data-quality)
  - [Accounts and demo mode](#accounts-and-demo-mode)
- [Architecture](#-architecture)
  - [System context](#system-context)
  - [Inside the single web process](#inside-the-single-web-process)
  - [Request flow: REST, tRPC and SSE](#request-flow-rest-trpc-and-sse)
  - [Market data pipeline](#market-data-pipeline)
  - [Paper order lifecycle](#paper-order-lifecycle)
  - [Fill and matching sequence](#fill-and-matching-sequence)
  - [Strategy job pipeline](#strategy-job-pipeline)
  - [Authentication flow](#authentication-flow)
  - [Data model](#data-model)
- [Tech stack](#-tech-stack)
- [Repository structure](#-repository-structure)
- [Getting started](#-getting-started)
- [Scripts](#-scripts)
- [Testing strategy](#-testing-strategy)
- [Deployment](#-deployment)
- [Security model](#-security-model)
- [Design decisions and trade-offs](#-design-decisions-and-trade-offs)
- [Honest limitations](#-honest-limitations)
- [Data sources and licensing](#-data-sources-and-licensing)
- [FAQ and troubleshooting](#-faq-and-troubleshooting)
- [Documentation](#-documentation)

---

## 🧭 What MAET is

> This repository is the Bun/TypeScript MAET. The older Python project, [MAET Terminal](https://github.com/tanmay-alpha/indian-algo-trading-platform) (FastAPI, SQLite), is a separate codebase; nothing here describes or depends on it.

MAET puts the whole loop of discretionary and systematic equity research for the Indian market into one web terminal: find a stock, read its chart and corporate actions, write a rule-based strategy, backtest it with Indian statutory charges, check whether its best parameters are a fluke, and then practise trading it in a margin-accounted paper account that only fills against live prices.

| | |
|---|---|
| 🔎 **Research** | Screener with saved screens and per-row source labels, stock pages with dividends and splits on the chart, a NIFTY 50 heatmap, peer comparison, watchlists and alerts. |
| 💼 **Paper trading** | `MARKET`, `LIMIT` and `STOP_LOSS_LIMIT` orders with OCO brackets, 5× margin, short selling, SERIALIZABLE fills, an append-only ledger with reconciliation, XIRR and a capital-gains estimate. |
| 🧪 **Strategy Lab** | Rule templates and an AST strategy language, look-ahead-safe backtests (signal on bar *i−1*, fill at bar *i*'s open), parameter sweeps with a robustness heatmap and the probability of backtest overfitting, walk-forward analysis, reproducible run reports. |
| 🎯 **Options** | Multi-leg Payoff Lab with exact breakevens, analytic max profit/loss (including "Unlimited"), Black-Scholes Greeks and a scenario grid; options-chain snapshots from Angel One. |
| 🌍 **World Monitor** | USGS earthquakes, NASA EONET events, GDELT headlines and World Bank macro on one map, with rule-based (not predictive) links to Indian sectors. |
| 🩺 **Data quality** | A public page that measures freshness, gaps and invalid bars of every stored series against the NSE calendar, and lists pipeline gaps detected from the tables themselves. |

Three principles run through the code:

1. **Every number has a source.** Quotes carry `source`, `quality` (`live`, `delayed`, `stale`, `synthetic`) and a timestamp. A delayed Yahoo price is labelled delayed and is never used to fill a paper order by default.
2. **Unavailable means unavailable.** If the account cannot load, the session expired or the database is down, the page shows a status line and a Retry button, not a plausible-looking default balance.
3. **Money-moving state lives in PostgreSQL.** Paper fills take a row lock on the account, run at SERIALIZABLE isolation with retries, and are protected by unique constraints and append-only triggers.

---

## 🗺️ Feature tour

### Research

- **Screener.** Presets (Gainers sorted by change % descending, Losers ascending, RSI, moving-average and cap-bucket filters), advanced filters, column sets and saved screens. Headers carry units, a missing value is "—" rather than 0, and the header states the price and fundamentals source with as-of times and stale flags.
- **Stock page.** TradingView Lightweight Charts on an IST axis (NSE bars read 09:15–15:30), dividend (D) and split/bonus (S) markers placed on the first bar that trades ex, the last 10 corporate actions, and a provenance panel for every figure.
- **Heatmap.** All-NSE heatmap and breadth for signed-in users; the NIFTY 50 from public quotes otherwise, with the quote source and time on the panel.
- **Landing.** Public market watch and index strip from one public quotes call, with the provider label.

<details>
<summary><b>More research pages</b></summary>

| Route | What it does |
|---|---|
| `/chart/:symbol`, `/chart-grid` | Full chart with timeframes, SMA/EMA/RSI/MACD/volume, paper fills and backtest trades drawn on the bar that contains them; a multi-symbol grid. |
| `/compare` | Peer comparison. |
| `/universe` | NSE stock universe browser. |
| `/watchlists`, `/alerts` | Server-side watchlists and alerts; alerts are evaluated on live ticks by an in-process worker. |
| `/journal` | Research journal and trade theses linked to orders. |
| `/news`, `/futures` | Labelled placeholders: no news or futures feed is connected, and the pages say so. |

</details>

### Paper trading

- **Portfolio ledger and reconciliation.** Every cash movement is a ledger row (`INITIAL_CASH`, `TRADE_REALIZED_PNL`, `EXECUTION_FEE`) with the balance after it, and `/portfolio` proves opening cash + realised P&L − charges = cash and cash + unrealised P&L = equity.
- **Tradebook import** (`/import`). A Zerodha Console tradebook, Groww order history or any mapped CSV is parsed **in the browser** (the file is never uploaded) into FIFO holdings, realised gains per financial year and XIRR. "Fill from MAET quotes" sends only the symbol list.
- **Responsive terminal.** Below 1024 px the sidebar becomes a slide-over and the terminal stacks account, chart and order tabs.
- **Order types.** `MARKET`, `LIMIT` and `STOP_LOSS_LIMIT`. `MARKET` and `LIMIT` entries may carry a stop-loss and take-profit; on the first fill they become a take-profit `LIMIT` and a stop-market exit linked as OCO, sized to the filled quantity.
- **Honest fills.** `MARKET` orders fill only while the NSE session is `OPEN` (09:15–15:30 IST, holidays excluded) against a quote from the order's own exchange that is live, not synthetic and at most `PAPER_EXECUTION_MAX_QUOTE_AGE_MS` old (15 s by default). Resting orders fill on live ticks, at most 10% of the volume traded since the previous tick, so a large order fills gradually.
- **Margin account.** 5× leverage, maintenance margin at 80% of allocated margin, short selling allowed; a 2-second risk monitor detects margin calls and liquidates. A fill that only reduces a position is never margin-rejected, so stops still work on an under-margined account.
- **Costs.** One statutory schedule shared with backtests: STT, exchange transaction charges, SEBI fee, stamp duty and 18% GST, side-aware and rounded to paise, plus slippage tiered by order value.
- **Returns and tax** (`/portfolio`). XIRR of the current account generation (Newton's method on $x=\ln(1+r)$ with a bisection fallback; `null`, never a wrong number, when there is no root) and an Indian capital-gains estimate: STCG s.111A / LTCG s.112A, the 23 Jul 2024 rate change (15% → 20%, 10% → 12.5%), the ₹1.25 lakh exemption for FY 2024–25 onward, loss set-off in the order the Act allows and 4% cess. Surcharge and slab rates are not modelled, and the page says so.
- **Realtime.** Fill, order and account events go to a transactional outbox, are published through Redis and fan out over Server-Sent Events on `/api/paper/stream`; when Redis is down the stream answers 503 and the UI polls (every 3 s with working orders, otherwise 10 s).

Full mechanics: [docs/PAPER_TRADING_ENGINE.md](docs/PAPER_TRADING_ENGINE.md).

### Strategy Lab

- **Templates and strategy language.** Seven rule templates (SMA/EMA crossover, RSI mean reversion, MACD, Donchian breakout, Bollinger mean reversion, RSI + MACD), each with its idea and where it fails. Strategies are an AST (`shared/strategy/`) saved as immutable, hashed versions.
- **Backtest.** Rules evaluated on bar *i−1*, filled at bar *i*'s open; total and annualised return, Sharpe, Sortino, Calmar, max drawdown, Ulcer index, win rate, profit factor and payoff ratio.
- **Parameter sweeps.** A Sharpe heatmap over two parameters, neighbour-stability scoring, flags (`OVERFIT_RISK`, `PARAMETER_INSTABILITY`, `LOW_SAMPLE_SIZE`, `HIGH_COST_DRAG`) and the **probability of backtest overfitting** via CSCV (Bailey, Borwein, López de Prado and Zhu, 2015), shown with its trial count and labelled as a retrospective in-sample pick.
- **Look-ahead safety, tested metamorphically.** A run truncated at time *T*, or with every bar after *T* replaced by unrelated data, must reproduce the full run's trades and equity before *T*; changing the fill bar's high, low, close or volume must not change anything decided at its open.
- **Risk gates.** `maximumDrawdownPercent` flattens and stops trading; `maximumDailyLossPercent` flattens and blocks entries until the next IST day; equity at or below zero always stops. Settings the engine does not implement are rejected by validation instead of silently ignored.
- **Walk-forward analysis.** Exact training → validation → test windows that tile the range; parameters picked by best training Sharpe; rejected windows hold cash and still count in every out-of-sample aggregate; Walk-Forward Efficiency is `null` with a reason when in-sample performance is not positive; benchmark = buy-and-hold over the same dates with the same costs.
- **Run reports** (`/research/reports`). Each completed backtest records the strategy version hash, engine versions, server commit, data window, candle fingerprint, effective costs and a SHA-256 reproducibility hash, downloadable as JSON and CSV; 2–4 runs can be compared on their shared dates, with warnings when their assumptions differ.
- **Bar replay** (`/replay`) and **deployments** (`/strategies/:id/deployments`). Replay steps through history bar by bar; live deployment stays disabled in the UI because the signal evaluator runs only as a separate script.

Full mechanics: [docs/RESEARCH_ENGINE.md](docs/RESEARCH_ENGINE.md).

### Options and the Payoff Lab

- **Exact, not sampled.** Expiry payoff is piecewise linear, so `expiryProfile` evaluates it at every strike: breakevens and max profit/loss are solved analytically, and the slope beyond the highest strike decides "Unlimited" without any large-number threshold.
- **Black-Scholes** price and Greeks (theta per calendar day, vega and rho per percentage point), checked against put-call parity and central finite differences; a spot-move × day scenario grid with an IV-shift slider.
- **Shareable.** The whole lab lives in the URL; invalid parameters are dropped instead of breaking the page. Index lot defaults follow NSE circular NSE/FAOP/70616 (NIFTY 65, BANKNIFTY 30, FINNIFTY 60) and stay editable. Premiums are your inputs, not live quotes.
- **Options chain** (`/options/:underlying`) shows persisted Angel One chain snapshots ingested by an admin; missing observations show as unavailable. "Open in Payoff Lab" pre-fills the lab.

### World Monitor

- USGS M4.5+ earthquakes (24 h) and NASA EONET open events (7 days) on a MapLibre GL map (OpenFreeMap dark style, attribution kept); GDELT headlines on sanctions, oil supply, shipping routes, rate decisions, export bans and conflict; World Bank GDP growth and CPI for India, the US, China, the euro area, Japan and the UK.
- **Exposure hints** come from a data-driven rule set (`shared/world/exposure-rules.ts`) that maps an event's region, category or headline keywords to Indian sectors and NSE symbols, and shows the exact rule that matched. They are labelled "Rule-based exposure hints, not predictions."
- Per-source TTL caches (USGS 1 min, EONET 5 min, GDELT 15 min per topic, World Bank 24 h) keep serving the last good payload, marked stale with its original timestamp, when a source fails. Render cannot reach EONET or GDELT, so the page fetches those two from the browser with the same normaliser and labels them "fetched by your browser".
- The TradingView ticker tape is display-only; MAET never reads those numbers.

### Data quality

`/data-quality` is public. It measures every tracked symbol against the latest completed NSE session (IST, holiday calendar): freshness, missing sessions and invalid bars over the last 60 sessions, last quote with its source and a Real-time/Delayed/Last close/Stale label judged from the quote time against the NSE session, fundamentals and corporate-action coverage, and **pipeline gaps detected from the tables themselves** (for example fundamentals without availability dates). Admins also get job queues, ingestion retries, the dead-letter queue and database/Redis status on `/admin/data-quality`.

### Accounts and demo mode

- **Sign-in** (`/login`): email + password sign-in, sign-up (with the "check your email" step when the Supabase project confirms emails), password reset by email, and sign-out, against Supabase Auth's REST API with the public anon key. A revoked session signs the browser out and says the session expired; signing out or switching user clears every cached query.
- **Synthetic demo** (`bun run seed:demo`): eight fictitious `DEMO-` companies with 2026 daily bars on the real NSE calendar, a demo user with a paper account and four fills made through the real fill writer, three saved screens and a backtest produced by the real engine. A demo build (`MAET_DEMO_MODE=1` + `VITE_MAET_DEMO_MODE=1`) shows a permanent "Demo — synthetic data, not market data" banner; quote labels always follow each quote's own source.

---

## 🏗️ Architecture

MAET is a Bun workspace monorepo with three packages: `src/` (the React frontend), `server/` (the Nitro backend) and `shared/` (pure domain logic and Zod contracts used by both). The deep dive with file citations for every claim is [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

### System context

```mermaid
flowchart LR
    user(["👤 Browser"])

    subgraph vercel["Vercel · maet-pi.vercel.app"]
        fe["TanStack Start SSR app<br/>React 19 · src/"]
        feq["Same-origin fallback<br/>/api/market/* routes"]
    end

    subgraph render["Render · maet.onrender.com · one free web service"]
        api["Nitro / h3 server<br/>REST · tRPC · SSE"]
        orch["In-process orchestrator<br/>quote store · tick bus · order matcher<br/>risk monitor · alerts · daily processor"]
        jobs["Strategy job runner<br/>backtests · sweeps · walk-forward"]
    end

    subgraph supa["Supabase"]
        auth["Supabase Auth<br/>GoTrue + JWKS"]
        pg[("PostgreSQL<br/>via Supavisor pooler")]
    end

    redis[("Upstash Redis<br/>candle cache · locks<br/>rate limits · paper pub/sub")]
    angel["Angel One SmartAPI<br/>REST + WebSocket"]
    yahoo["Yahoo Finance<br/>delayed quotes · candles<br/>dividends · splits"]
    nse["NSE<br/>company master · indices"]
    world["USGS · NASA EONET<br/>GDELT · World Bank"]
    bq[("BigQuery<br/>optional sink")]

    user --> fe
    user -- "sign-in, sign-up, reset" --> auth
    fe -- "REST · tRPC · SSE<br/>Bearer JWT" --> api
    fe -. "backend unreachable" .-> feq
    feq --> yahoo
    api --> orch
    api --> jobs
    api --> pg
    api --> redis
    api -- "verify JWT (JWKS)" --> auth
    orch --> angel
    api --> yahoo
    orch --> nse
    api --> world
    api -.-> bq
```

### Inside the single web process

`startOrchestrator()` boots everything below inside one Node process on Render; Nitro's `close` hook runs a bounded (20 s) graceful shutdown in reverse order.

| Component | Behaviour |
|---|---|
| `quoteStore` | Latest tick per symbol in memory, fed by the tick bus. Quotes are **not** cached in Redis. |
| `AngelOneWorker` | Logs in (retry 15 s, fresh login daily at 08:30 IST) and streams subscribed NSE tokens over the SmartAPI WebSocket, within a 1,000-token budget filled in priority order: paper interest, then alerts, then stream viewers. |
| `OrderMatcherWorker` | Matches resting paper orders on every executable tick and runs the 2 s margin monitor. |
| `alertEvaluatorWorker` | Evaluates active alerts on ticks. |
| `CandleWriter`, `MarketClockWorker` | One-minute bars from ticks; market-phase events once per second. |
| Daily processor | After 18:30 IST on trading days, under a Redis `SET NX` lock: company master, candles and quote snapshots, fundamentals, Yahoo corporate actions, market-cap buckets, candle retention. |
| Paper outbox publisher | Claims outbox events, publishes them to Redis and marks them in one transaction (at-least-once). |
| Strategy job runner | Executes queued backtests, sweeps and walk-forward runs one at a time (unless `STRATEGY_JOBS_IN_PROCESS=false`). |
| Portfolio snapshot job | Writes the daily paper equity snapshot after each NSE close. |

### Request flow: REST, tRPC and SSE

```mermaid
sequenceDiagram
    autonumber
    participant B as Browser
    participant MW as Middleware<br/>CORS · rate limit · body cap
    participant R as REST /api/market/*
    participant T as tRPC /api/trpc/*
    participant Q as quote-service
    participant DB as PostgreSQL
    participant RD as Redis
    participant S as SSE streams

    B->>MW: GET /api/market/quotes?symbols=RELIANCE,TCS
    MW->>R: allowed (token bucket per IP)
    R->>Q: loadQuotes(symbols)
    Q-->>R: fresh stream tick, else Angel One REST, else Yahoo (delayed)
    R-->>B: quotes + source, delayed, marketPhase, errors

    B->>MW: GET /api/trpc/paperTrading.getState?input=… (Bearer JWT)
    MW->>MW: verify JWT, per-IP and per-user buckets
    MW->>T: event.context.auth
    T->>DB: queries filtered by userId
    T-->>B: typed result (Zod-validated input)

    B->>S: GET /api/market/stream?symbols=…
    S-->>B: snapshot, then ticks coalesced every 200 ms
    B->>S: GET /api/paper/stream (Bearer JWT)
    RD-->>S: outbox events via one shared subscriber
    S-->>B: PAPER_ORDER_FILLED, PAPER_ACCOUNT_UPDATED, heartbeat
    Note over B,S: Redis down → /api/paper/stream answers 503 and the UI polls
```

- Queries are `GET /api/trpc/<path>?input=…`, mutations `POST`; batching is disabled to prevent request amplification, and each tRPC request has a 30 s timeout.
- Public market fetches go to the backend first (12 s timeout) and fall back to same-origin TanStack routes on Vercel, which effectively serve delayed Yahoo data.
- The market stream is unauthenticated but bounded: 100 connections per process, 20 per IP (`MARKET_STREAM_MAX_PER_IP`), catalogued symbols only.

### Market data pipeline

```mermaid
flowchart TB
    subgraph sources["Providers"]
        ws["Angel One WebSocket<br/>live NSE ticks"]
        rest["Angel One REST<br/>FULL quote snapshots"]
        yq["Yahoo Finance<br/>delayed quotes · candles · events"]
        nm["NSE company master<br/>index constituents"]
    end

    subgraph live["Live path (in memory)"]
        bus(("tick bus"))
        qs["quoteStore"]
        cw["CandleWriter<br/>1-minute bars"]
        om["Order matcher<br/>+ risk monitor"]
        al["Alert evaluator"]
        ms["/api/market/stream<br/>SSE"]
    end

    subgraph batch["Batch path"]
        dp["Daily processor<br/>after 18:30 IST · Redis lock"]
        ing["Ingestion engine<br/>admin-triggered · validation<br/>retries · dead-letter queue"]
    end

    subgraph store["Persistence"]
        pg[("PostgreSQL<br/>candles · quote_snapshots<br/>fundamentals · corporate_actions<br/>ingestion_runs · dead_letter_queue")]
        rc[("Redis<br/>Yahoo candle cache")]
        bq[("BigQuery<br/>optional")]
    end

    ws --> bus
    rest --> bus
    yq -- "fallback, labelled delayed" --> bus
    bus --> qs & cw & om & al & ms
    nm --> dp
    yq --> dp
    dp --> pg
    yq --> ing
    ing -- "validated bars only" --> pg
    ing -.-> bq
    yq -.-> rc
    pg --> consumers["Charts · screener · breadth<br/>backtests · data-quality report"]
```

Every quote is relabelled by `sessionQuality`: a broker quote is `delayed` outside the `OPEN` phase, so a 15:29 last-traded price cannot fill a paper order at 15:45. Ingested bars must have positive prices, `low ≤ open, close ≤ high`, integer volume ≥ 0 and a timestamp between 1990 and now.

### Paper order lifecycle

```mermaid
stateDiagram-v2
    [*] --> PENDING: MARKET or LIMIT placed · bracket take-profit created
    [*] --> TRIGGER_PENDING: STOP_LOSS_LIMIT placed · bracket stop created
    TRIGGER_PENDING --> TRIGGERED: tick crosses the stop
    PENDING --> FILLED: fill completes the quantity
    PENDING --> PARTIALLY_FILLED: fill capped by traded volume
    TRIGGERED --> FILLED
    TRIGGERED --> PARTIALLY_FILLED
    PARTIALLY_FILLED --> PARTIALLY_FILLED: further partial fill
    PARTIALLY_FILLED --> FILLED
    PENDING --> CANCELLED: user cancel · reset · margin call · OCO · position closed
    TRIGGER_PENDING --> CANCELLED: user cancel · reset · margin call · OCO
    TRIGGERED --> CANCELLED: user cancel · reset · margin call · OCO
    PARTIALLY_FILLED --> CANCELLED: remainder cancelled
    PENDING --> REJECTED: liquidation close order could not fill
    FILLED --> [*]
    CANCELLED --> [*]
    REJECTED --> [*]
```

A user `MARKET` order is inserted and filled in the same transaction; if the fill is refused, the whole transaction rolls back, so it ends `FILLED` or leaves no row at all.

### Fill and matching sequence

```mermaid
sequenceDiagram
    autonumber
    participant WS as Angel One WebSocket
    participant Bus as tick bus
    participant M as OrderMatcherWorker
    participant TP as Tick processor
    participant DB as PostgreSQL
    participant OB as Outbox → Redis → SSE

    WS->>Bus: tick (NSE, live, cumulative volume)
    Bus->>M: tick
    M->>M: evaluateExecutionQuote: drop delayed, stale,<br/>synthetic or older than 15 s
    M->>TP: processTick(tick)
    TP->>TP: liquidityCap = max(1, ⌊10% × volume since last tick⌋)<br/>0 when nothing traded
    TP->>DB: SELECT working orders for the symbol (no locks)
    loop each candidate, own SERIALIZABLE transaction
        TP->>DB: paper_accounts FOR UPDATE (skip unless ACTIVE)
        TP->>DB: order FOR UPDATE · re-check status, generation, quote fingerprint
        opt stop still TRIGGER_PENDING
            TP->>DB: TRIGGERED when the price crosses the stop
        end
        TP->>DB: positions FOR UPDATE · bracket exits capped at the open position
        TP->>DB: applyFill: fill, order, position, account,<br/>2 ledger rows, bracket exits, outbox events
        TP->>DB: COMMIT (retry on 40001 / 40P01, at most 3 attempts)
    end
    DB-->>OB: PAPER_ORDER_FILLED · PAPER_POSITION_UPDATED · PAPER_ACCOUNT_UPDATED
```

Double fills are blocked in layers: the account row lock, the re-read under lock, the per-order fingerprint of the last quote that filled it, unique `(order_id, quote_fingerprint)` and `(order_id, execution_sequence)` constraints, and SERIALIZABLE retries. A client `idempotencyKey` (unique per user and account generation) makes retried requests return the original order with `idempotentReplay: true`.

### Strategy job pipeline

```mermaid
flowchart LR
    ui["Strategy Lab UI"] -- "strategyBacktests.createJob<br/>strategyOptimisation.createSweep / walk-forward" --> q
    subgraph pgq["PostgreSQL job tables"]
        q["QUEUED<br/>per-user advisory lock<br/>≤ 3 queued/running per kind"]
        r["RUNNING<br/>heartbeat every 30 s"]
        c["COMPLETED<br/>trades · equity points<br/>performance snapshot<br/>reproducibility metadata"]
        f["FAILED / CANCELLED"]
    end
    q -- "claim oldest<br/>FOR UPDATE SKIP LOCKED" --> r
    r --> run["runBacktestV3<br/>backtest · sweep · walk-forward workers"]
    run --> c
    r -- "time budget 15 min<br/>> 50,000 bars · error · cancel" --> f
    c --> rep["/research/reports<br/>JSON + CSV, SHA-256 hash"]
    sync["backtestV2.run<br/>(synchronous, inside the request)"] --> runs[("backtest_runs<br/>newest 50 per user")]
```

The runner yields to the event loop after every backtest, requeues stale `RUNNING` jobs and fails them once older than 6 hours. Set `STRATEGY_JOBS_IN_PROCESS=false` and run `bun run worker:strategy-jobs` to move it to its own process.

### Authentication flow

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant FE as Frontend /login
    participant GT as Supabase Auth (GoTrue REST)
    participant API as MAET backend
    participant J as Supabase JWKS

    U->>FE: email + password
    FE->>GT: POST /auth/v1/token?grant_type=password (anon key)
    GT-->>FE: access_token (JWT) + refresh_token
    FE->>FE: store session in localStorage
    FE->>API: tRPC call, Authorization: Bearer JWT
    API->>J: createRemoteJWKSet (cached)
    API->>API: verify signature, issuer, audience "authenticated"<br/>userId = sub · admin only from app_metadata.role
    API-->>FE: data, or 401 → one refresh-and-retry → "session expired"

    rect rgba(127,127,127,0.12)
    note over U,GT: Password reset
    U->>FE: "Forgot password" with email
    FE->>GT: POST /auth/v1/recover?redirect_to=<origin>/login
    GT-->>U: email link (same answer whether or not the account exists)
    U->>FE: opens link: session in the URL fragment (type=recovery)
    FE->>FE: strip fragment from history first
    FE->>GT: GET /auth/v1/user with the fragment token
    GT-->>FE: user (token accepted) → session stored
    FE->>FE: /login?setPassword=1
    U->>FE: new password
    FE->>GT: PUT /auth/v1/user {password}
    end

    U->>FE: sign out
    FE->>GT: refresh if expired (5 s bound), clear local session,<br/>POST /auth/v1/logout?scope=local
```

### Data model

The paper-trading core, users and Strategy Lab tables (from `server/db/schema.ts`; constraints that live only in SQL come from the numbered migrations in `server/db/migrations/`):

```mermaid
erDiagram
    users ||--o| paper_accounts : "owns (PK = user_id)"
    users ||--o{ paper_orders : places
    users ||--o{ paper_positions : holds
    users ||--o{ paper_fills : receives
    users ||--o{ paper_ledger_entries : "cash moves"
    users ||--o{ paper_outbox_events : notifies
    users ||--o{ paper_portfolio_snapshots : "daily equity"
    paper_orders ||--o{ paper_orders : "bracket parent"
    paper_orders ||--o{ paper_fills : "filled by"
    paper_fills ||--o{ paper_ledger_entries : "P&L + fee rows"
    users ||--o{ strategy_definitions : writes
    strategy_definitions ||--o{ strategy_versions : "immutable versions"
    strategy_versions ||--o{ strategy_backtest_jobs : "runs"
    strategy_backtest_jobs ||--o{ strategy_backtest_trades : produces
    strategy_backtest_jobs ||--o{ strategy_equity_points : produces
    strategy_definitions ||--o{ strategy_parameter_sweeps : optimises
    strategy_parameter_sweeps ||--o{ strategy_sweep_results : "one per combination"
    strategy_definitions ||--o{ strategy_walk_forward_runs : validates
    strategy_walk_forward_runs ||--o{ strategy_walk_forward_windows : "T/V/test windows"

    users {
        uuid id PK
        text email UK
        text display_name
    }
    paper_accounts {
        uuid user_id PK
        numeric cash_balance
        numeric initial_cash
        numeric realized_pnl
        numeric allocated_margin
        numeric maintenance_margin
        int leverage_factor
        enum status "ACTIVE | LIQUIDATION_PENDING | LIQUIDATED"
        int generation "reset = generation + 1"
        bigint version
    }
    paper_orders {
        uuid id PK
        uuid user_id FK
        uuid parent_order_id FK
        text symbol
        enum type "MARKET | LIMIT | STOP_LOSS_LIMIT | STOP_LOSS_MARKET"
        enum status
        int qty
        int filled_qty
        numeric limit_price
        numeric stop_price
        text idempotency_key "unique per user + generation"
        text last_quote_fingerprint
        int generation
    }
    paper_positions {
        uuid id PK
        uuid user_id FK
        text symbol
        text exchange
        text side "LONG | SHORT"
        int total_shares
        numeric average_entry_price
        int generation
    }
    paper_fills {
        uuid id PK
        uuid order_id FK
        numeric fill_price
        numeric fees
        numeric realized_pnl
        text quote_source
        text quote_quality
        text quote_fingerprint "unique per order"
        int execution_sequence "unique per order"
    }
    paper_ledger_entries {
        uuid id PK
        uuid fill_id FK
        text entry_type "INITIAL_CASH | TRADE_REALIZED_PNL | EXECUTION_FEE"
        numeric amount
        numeric balance_after
        int generation
    }
    paper_outbox_events {
        uuid id PK
        text event_type
        text status "PENDING | PUBLISHED"
        int attempt_count
    }
    paper_portfolio_snapshots {
        uuid user_id FK
        int generation
        date snapshot_date
        boolean is_final
    }
    strategy_definitions {
        uuid id PK
        uuid user_id FK
        jsonb current_draft
    }
    strategy_versions {
        uuid id PK
        int version_number "unique per strategy"
        text definition_hash "unique per strategy"
        text engine_version
    }
    strategy_backtest_jobs {
        uuid id PK
        text status "QUEUED | RUNNING | COMPLETED | FAILED | CANCELLED"
        jsonb reproducibility_metadata
        jsonb warnings
    }
```

Fills and ledger rows are **append-only**: triggers raise on `UPDATE` or `DELETE` (migration `0012`). Cash only changes through the ledger, so for every account generation `cash = Σ ledger amounts`. Market and research data live in `companies`, `candles` (primary key `(symbol, timeframe, ts)`), `quote_snapshots`, `fundamentals`, `corporate_actions`, `option_*` snapshot tables, `ingestion_runs` and `dead_letter_queue`; the full table list is in [docs/ARCHITECTURE.md §4](docs/ARCHITECTURE.md#4-data-model).

---

## 🧰 Tech stack

| Layer | Technology | Used for |
|---|---|---|
| Language | TypeScript 5.8 (strict) | Everything: frontend, backend, shared domain logic, tests |
| Runtime and tooling | Bun 1.3.14 (install, scripts, unit/integration tests) · Node 22 (production backend) | One lockfile for three workspaces; CI boots the built backend on Node 22 |
| Frontend | React 19, TanStack Start + Router (file routes, SSR), TanStack Query, Vite 8, Tailwind CSS 4, Radix UI, Zustand, lucide icons | Pages, data fetching and caching, styling |
| Charts and maps | TradingView Lightweight Charts, Recharts, MapLibre GL | Candlesticks on an IST axis, analytics charts, World Monitor map (all lazy-loaded) |
| Backend | Nitro (`nitropack`) on h3, tRPC 11, Zod, pino | File-based REST and SSE routes, typed procedures, validation, redacted logging |
| Data | PostgreSQL (Supabase) via Drizzle ORM + `postgres-js` | Durable state, 30 numbered SQL migrations, RLS |
| Cache and messaging | Redis (Upstash) via `ioredis` | Yahoo candle cache, daily-processor lock, optional shared rate-limit buckets, paper pub/sub |
| Auth | Supabase Auth (GoTrue REST) + `jose` JWKS verification | Email/password sign-in, password reset, JWT verification on the server |
| Market data | Angel One SmartAPI (REST + WebSocket), Yahoo Finance, NSE | Live NSE quotes, delayed fallback and history, company master |
| Analytics (optional) | Google BigQuery | Sink of the ingestion engine; Postgres writes never depend on it |
| Testing | `bun test`, PostgreSQL 16 service containers, Playwright | Unit, integration, concurrency, migration-upgrade and end-to-end suites |
| Hosting | Vercel (frontend), Render (backend), Supabase, Upstash | Free tiers, wired through Vercel Marketplace resources |

---

## 🗂️ Repository structure

```text
MAET/
├── .github/workflows/
│   ├── ci.yml                    # typecheck, lint, test wiring, unit/integration/concurrency/advanced, Playwright, builds
│   ├── deploy-render.yml         # waits for /api/ready on the pushed commit, then smoke-tests the backend
│   └── verify-vercel.yml         # waits until maet-pi.vercel.app serves the pushed commit (x-maet-build)
├── docs/
│   ├── ARCHITECTURE.md           # system context, request flows, data model, security, failure behaviour
│   ├── PAPER_TRADING_ENGINE.md   # order lifecycle, fill writer, margin, ledger, charges, idempotency
│   ├── RESEARCH_ENGINE.md        # runner-v3, costs, walk-forward, metrics, corporate actions, payoff lab
│   └── DEPLOYMENT.md             # targets, health contract, release gates, restore runbook
├── server/                       # Backend (Nitro / h3 / tRPC), deployed to Render
│   ├── api/                      # /api/* file routes: market, paper, world, health, ready, tRPC entry + routers
│   ├── data/                     # Drizzle client, Redis, BigQuery, Angel One, Yahoo and NSE adapters
│   ├── db/
│   │   ├── migrations/           # 0001–0030 SQL migrations + upgrade integration tests
│   │   ├── seeds/                # reference data (market_baseline_metrics.sql)
│   │   └── schema.ts             # Drizzle table definitions
│   ├── domain/                   # market clock/quotes, strategy (runner-v3, walk-forward, robustness), backtest metrics, screener, calculators
│   ├── infra/                    # event bus, logger, health, encryption, client IP, graceful shutdown
│   ├── middleware/               # CORS allowlist, token-bucket rate limiting, 256 KiB body cap
│   ├── modules/                  # feature services: paper-trading, strategy-jobs, research-reports, world, data-quality, demo, …
│   ├── plugins/                  # orchestrator, strategy job runner, paper portfolio snapshots
│   ├── routes/health/            # admin-only /health/detailed
│   ├── scripts/                  # migrations, demo seed, DB checks, test-wiring check, job worker
│   ├── workers/                  # Angel One feed, order matcher, alerts, daily processor, job functions, ingestion engine
│   ├── config.ts                 # environment validation
│   └── orchestrator.ts           # starts/stops workers, manages market subscriptions
├── shared/                       # Pure code used by both sides
│   ├── domain/                   # paper-trading execution & margin, Indian equity charges, XIRR & capital gains, import, options
│   ├── indicators/               # canonical indicator implementations
│   ├── strategy/ · screener/ · research/   # AST, schemas and contracts
│   ├── symbols/                  # NIFTY 50 catalogue, NSE holidays
│   ├── types/                    # Zod market/order contracts and the execution-quote policy
│   └── world/                    # World Monitor contracts, normalisers, exposure rules
├── src/                          # Frontend (React 19 / TanStack Start / Vite), deployed to Vercel
│   ├── components/               # chart, trading, strategy, payoff, world, data-quality, import, ui, …
│   ├── hooks/                    # React Query adapters for quotes, candles, streams, paper account
│   ├── lib/                      # tRPC client, market API, auth session/token, SSE client, formatters
│   ├── routes/                   # file routes (_app.*.tsx pages, api.market.* fallbacks, login)
│   └── store/                    # browser-only state
├── tests/
│   ├── canonical-indicators.test.ts
│   └── e2e/                      # Playwright specs + fixture backend (support/mock-api.ts)
├── scripts/                      # smoke-deploy.ts, load-test.ts, bundle budget check
├── package.json                  # workspaces and every project script
├── playwright.config.ts
├── render.yaml                   # Render blueprint for the backend
└── vercel.json                   # Vercel build for the frontend
```

<details>
<summary><b>How to read file names</b></summary>

| Pattern | Meaning |
|---|---|
| `*.get.ts`, `*.post.ts`, `*.delete.ts` | Nitro file route for that HTTP method |
| `[trpc].ts` | the catch-all tRPC entry |
| `_app.*.tsx` | a page inside the application shell; `$symbol` is a URL parameter |
| `api.market.*.ts` (in `src/routes/`) | same-origin market fallback routes on Vercel |
| `-*.test.ts` (in `src/routes/`) | route tests; the `-` prefix keeps them out of the route tree |
| `*.test.ts` | unit test (`bun test`) |
| `*.integration.test.ts`, `*.postgres.integration.test.ts` | needs a disposable PostgreSQL (`TEST_DATABASE_URL`) |
| `*.spec.ts` (in `tests/e2e/`) | Playwright end-to-end spec |
| `routeTree.gen.ts` | generated by the TanStack router plugin; never edit by hand |

</details>

---

## 🚀 Getting started

### Prerequisites

| Tool | Version | Why |
|---|---|---|
| [Bun](https://bun.sh/) | ≥ 1.3.14 | package manager, script runner, test runner |
| Node.js | ≥ 22 | production runtime of the backend bundle |
| PostgreSQL | 16 (local Docker or Supabase) | durable state; tests need a disposable database |
| Redis | 7 (local Docker or Upstash) | required by the server outside tests |
| Docker | optional | the quickest way to get Postgres and Redis locally |

### 1. Install

```bash
git clone https://github.com/tanmay-alpha/MAET.git
cd MAET
bun install --frozen-lockfile
```

### Shortest demo: quote → paper fill → closing equity curve

Needs only Bun and Docker: no `.env`, broker, network data or Redis. Everything is simulated.

```bash
docker run -d --name maet-paper-demo -e POSTGRES_PASSWORD=postgres -p 127.0.0.1:5434:5432 postgres:16
export TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5434/postgres   # PowerShell: $env:TEST_DATABASE_URL="..."
bun run demo:paper   # if the connection is refused, Postgres is still starting: run it again
docker rm -f maet-paper-demo
```

It creates its own database, applies the migrations, runs the real order service and snapshot scheduler at fixed IST times and drops the database again. The output ends with the same figures every time:

```text
Closing equity curve
  2026-12-31  equity 1000383.12 = cash 999988.12 + unrealised 395.00  (final: true, stale: false)
  2027-01-01  equity 1000233.12 = cash 999988.12 + unrealised 245.00  (final: true, stale: false)
```

| Step | Code |
|---|---|
| The scripted walk | `server/modules/demo/paper-session.ts` |
| Session and quote gates, fill, ledger | `placeMarketOrder` in `server/modules/paper-trading/service.ts`, `applyFill` in `fill-writer.ts` |
| IST calendar | `server/domain/market/clock.ts`, `shared/symbols/nse-holidays.json` |
| Closing snapshot and its retries | `server/modules/paper-trading/portfolio-snapshots.ts`, `portfolio-snapshot-scheduler.ts` |

### 2. Configure the environment

```bash
cp .env.example .env
```

Vite reads `.env` from the repository root (`src/vite.config.ts` sets `root: ".."`). Bun and Nitro load `.env` from the directory they run in, so for `bun run --cwd server dev` also copy it to `server/.env` (or export the variables in your shell).

> [!WARNING]
> Outside tests, `server/config.ts` refuses to start unless `SUPABASE_URL`, `SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `UPSTASH_REDIS_URL`, `ANGELONE_MASTER_KEY` (≥ 32 characters) and the four `ANGELONE_*` credentials are set. If the Angel One login fails, quotes fall back to delayed Yahoo data. Never commit real values: `.env` and `.env.*.local` are git-ignored.

<details open>
<summary><b>Environment variables (<code>.env.example</code>)</b></summary>

**Server: required outside tests**

| Variable | Description |
|---|---|
| `SUPABASE_URL` | Supabase project URL; also the JWT issuer and JWKS host |
| `SUPABASE_ANON_KEY` | Supabase anon key |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase service-role key (server only) |
| `SUPABASE_DB_URL` | Postgres URL. Use the Supavisor **transaction** pooler (port 6543, `sslmode=require`). Falls back to `DATABASE_URL`, then `POSTGRES_URL` |
| `UPSTASH_REDIS_URL` | Redis protocol URL (`rediss://…` for Upstash, `redis://127.0.0.1:6379` locally) |
| `ANGELONE_MASTER_KEY` | Encryption key for stored broker credentials, at least 32 characters |
| `ANGELONE_API_KEY`, `ANGELONE_CLIENT_ID`, `ANGELONE_PIN`, `ANGELONE_TOTP_SECRET` | Angel One SmartAPI credentials for the live NSE feed |

**Server: optional**

| Variable | Default | Description |
|---|---|---|
| `ALERT_WEBHOOK_URL` | unset | Webhook for alert routing |
| `NSE_HOLIDAYS_JSON` | unset | JSON array of one-off closures (`YYYY-MM-DD`) added to the bundled NSE calendar, which holds the complete 2026 and 2027 lists. Malformed or repeated dates are rejected. An override never makes a year count as covered |
| `BIGQUERY_PROJECT`, `BIGQUERY_DATASET`, `GOOGLE_APPLICATION_CREDENTIALS` | unset | Optional BigQuery sink of the ingestion engine; when unset, warehouse writes fail and are logged and Postgres is unaffected |
| `PAPER_EXECUTION_MAX_QUOTE_AGE_MS` | `15000` | Oldest quote a paper fill may use |
| `PAPER_EXECUTION_ALLOW_DELAYED` | `false` | Allow paper fills against delayed (Yahoo) quotes |
| `PAPER_INITIAL_CASH_INR` | `1000000` | Starting cash of a paper account (₹10 lakh) |
| `RATE_LIMIT_ENABLED` | `true` | Token-bucket rate limiting on `/api/*` |
| `RATE_LIMIT_STORE` | `memory` | `memory` (per instance) or `redis` (shared, atomic Lua; falls back to memory) |
| `RATE_LIMIT_IP_CAPACITY`, `RATE_LIMIT_IP_REFILL_PER_SEC` | `300`, `5` | Per-client-IP bucket |
| `RATE_LIMIT_USER_CAPACITY`, `RATE_LIMIT_USER_REFILL_PER_SEC` | `120`, `2` | Per-signed-in-user bucket |
| — | — | The sign-up limit (5 per hour per client IP) is kept in Redis whenever `UPSTASH_REDIS_URL` is set, regardless of `RATE_LIMIT_STORE`, and falls back to process memory (same budget) if Redis is missing or a call fails |
| `MARKET_STREAM_MAX_PER_IP` | `20` | Live market streams one client address may hold |
| `TRUSTED_PROXY_HOPS` | `0` | Proxies that each append one `X-Forwarded-For` entry; `cf-connecting-ip` / `true-client-ip` are used first either way |
| `STRATEGY_JOBS_IN_PROCESS` | `true` (off in tests) | Run the strategy job queue inside the API process; set `false` when `bun run worker:strategy-jobs` runs it |
| `STRATEGY_JOB_TIME_BUDGET_MS` | `900000` | A single job still running after this long is failed |
| `MAET_DEMO_MODE` | `0` | `1` makes `capabilities.get` report `demoMode` |
| `FRONTEND_ORIGIN` | local dev hosts + Vercel hosts | Comma-separated exact CORS origins (set in `render.yaml`) |
| `NODE_ENV`, `PORT` | `development`, `3000` | Runtime mode and port |

**Frontend (Vite, inlined into the browser bundle: public values only)**

| Variable | Description |
|---|---|
| `VITE_API_URL` | Backend origin, e.g. `http://localhost:3000` |
| `VITE_SUPABASE_URL` | Supabase project URL for sign-in |
| `VITE_SUPABASE_ANON_KEY` | Supabase anon key (public by design). Without these two the sign-in pages say "Sign-in is not configured" |
| `VITE_MAET_DEMO_MODE` | `1` builds the demo frontend with a permanent "synthetic data" banner |

</details>

### 3. Start local Postgres and Redis (optional, with Docker)

```bash
docker run -d --name maet-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=maet -p 127.0.0.1:5432:5432 postgres:16
docker run -d --name maet-redis -p 127.0.0.1:6379:6379 redis:7
```

### 4. Apply migrations

`server/scripts/apply-migrations.ts` never picks a database on its own: it migrates `MIGRATION_DATABASE_URL` (or `TEST_DATABASE_URL` only when `NODE_ENV=test`) and otherwise exits with an error. Each file and its `_applied_migrations` row commit in one transaction.

```bash
MIGRATION_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/maet bun run server/scripts/apply-migrations.ts
```

### 5. Run the app

```bash
# Terminal 1: backend (Nitro dev server: REST, tRPC, SSE, in-process workers) on :3000
bun run --cwd server dev

# Terminal 2: frontend (Vite dev server); VITE_API_URL points it at the backend
bun run --cwd src dev
```

> [!NOTE]
> The root `bun run dev` only runs the standalone orchestrator module (`server/orchestrator.ts`); it does not start the API or the website.

### 6. Seed the synthetic demo (no market data, no credentials)

```bash
docker run -d --name maet-demo-pg -e POSTGRES_PASSWORD=postgres -e POSTGRES_DB=maet_demo -p 127.0.0.1:5433:5432 postgres:16
export MIGRATION_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5433/maet_demo
bun run server/scripts/apply-migrations.ts
bun run seed:demo
```

The seed writes eight `DEMO-` companies (seeded geometric Brownian motion with regime switches, rounded to the 0.05 tick), a demo user (`demo@maet.invalid`), a paper account with four fills through the real fill writer, three saved screens and a completed backtest from the real runner. Rerunning replaces only demo rows. It refuses non-local hosts, databases named like `prod`/`live`, the app's own `DATABASE_URL`/`SUPABASE_DB_URL`, and any database that already holds non-demo users or companies, unless `--i-know` is passed. For a demo deployment set `MAET_DEMO_MODE=1` on the server and build the frontend with `VITE_MAET_DEMO_MODE=1`; live paper trading still rejects synthetic quotes.

---

## 📜 Scripts

Run from the repository root.

| Script | What it does |
|---|---|
| `bun run build` | Production build of the frontend (`src/`) |
| `bun run --cwd server build` | Production build of the backend (`server/.output`) |
| `bun run typecheck` | `tsc --noEmit` for frontend and server |
| `bun run lint` | ESLint on the frontend |
| `bun run --cwd src format` | Prettier on the frontend |
| `bun run test` | `test:phase1` = unit + integration + concurrency |
| `bun run test:unit` | Unit tests, no database (server domain/data/infra/routes, shared, frontend) |
| `bun run test:integration` | Paper-trading and migration integration suites (PostgreSQL) |
| `bun run test:concurrency` | Paper-trading concurrency races (PostgreSQL) |
| `bun run test:advanced` | Migrates the test DB, then every remaining PostgreSQL feature suite and migration-upgrade test |
| `bun run test:all` | unit + integration + concurrency + advanced |
| `bun run test:e2e` | Playwright against a production build and the fixture backend |
| `bun run test:<suite>` | One suite, e.g. `test:alerts`, `test:options`, `test:strategy-jobs`, `test:portfolio-backtest`, `test:strategy-engine`, `test:demo`, `test:migration-0030` |
| `bun run test:db-migrate` | Apply migrations to `TEST_DATABASE_URL` |
| `bun run test:load` | Bounded read-only load test of a local/staging backend (`-- --base http://127.0.0.1:3000`) |
| `bun run check:test-wiring` | Fail if any tracked `*.test.ts` is not reachable from `test:all` |
| `bun run check:bundle` | Fail if the landing route's initial JS grows > 10% over `scripts/bundle-budget.json` |
| `bun run check:db` | Connectivity check using `.env` |
| `bun run verify:db` | Read-only post-restore verifier (migrations, schema, row counts, paper invariants, RLS) |
| `bun run demo:paper` | One paper fill carried to a closing equity curve, in a throwaway database |
| `bun run seed:demo` | Seed the synthetic demo dataset |
| `bun run seed:baselines` | Load `server/db/seeds/market_baseline_metrics.sql` |
| `bun run enrich:nifty500` | Enrich NIFTY 500 company metadata |
| `bun run smoke:screener-v4` | Screener smoke test |
| `bun run worker:strategy-jobs` | Run the strategy job queue as its own process |
| `bun run worker:evaluator` | Run the strategy deployment evaluator |
| `bun run scripts/smoke-deploy.ts --sha <commit>` | Read-only smoke test of the deployed frontend and backend |

---

## 🧪 Testing strategy

```mermaid
flowchart TB
    pr(["pull request / push to main"]) --> v & i & c & a & e
    v["validate<br/>typecheck · lint · check:test-wiring · test:unit"]
    i["paper-trading-integration<br/>test:integration · postgres:16"]
    c["paper-trading-concurrency<br/>test:concurrency · postgres:16"]
    a["advanced-features<br/>test:advanced · postgres:16"]
    e["e2e<br/>Playwright · fixture backend"]
    v & i & c & a --> bf["build-frontend<br/>bun run build · check:bundle"]
    v & i & c & a --> bb["build-backend<br/>nitro build · boot on Node 22<br/>probe /api/health for the commit"]
```

| Layer | Command | What it proves |
|---|---|---|
| Unit | `test:unit` | Pure domain logic: execution, margin, charges, indicators, metrics, XIRR, tax rules, payoff and Black-Scholes, exposure rules, route validation. No database or network. |
| Property and metamorphic | part of `test:unit` | Seeded random checks: fills never exceed ⌊volume × rate⌋; post-order portfolio caps hold; truncation and random-future invariance of backtests; paper cash/realised/margin/fees reconcile after every fill; a position-reducing fill is never margin-rejected; walk-forward spans tile the range; PBO agrees with direct CSCV; the Angel One token budget is never exceeded. Every failure reproduces from its seed. |
| Integration | `test:integration` | Paper engine against real PostgreSQL 16: engine integrity, risk checks and liquidation, portfolio snapshots, the returns/tax report, migration 0023 upgrades, the live feed, strategy versions. |
| Concurrency | `test:concurrency` | Cancels racing fills, concurrent partial-fill ticks and concurrent deliveries of one idempotency key on real PostgreSQL. |
| Advanced | `test:advanced` | Every other database-backed feature (alerts, scorecard, peers, breadth, screener DSL, backtests, data quality, corporate actions, options, strategy jobs/optimisation/deployments/replay, research reports, demo, tenant isolation and RLS) plus migration-upgrade tests 0013–0030 and the migration runner. |
| End-to-end | `test:e2e` | Builds the frontend in production mode with `VITE_API_URL=https://api.test`, serves it with Node, and answers every backend and Supabase Auth request from `tests/e2e/support/mock-api.ts`. Covers landing, screener, charts and corporate actions, quote freshness, the paper terminal and account states (signed in, signed out, expired session, backend down), sign-in/up/out and refresh, ledger reconciliation, strategy creation, import, Payoff Lab, World Monitor, data quality, the in-app error panel, lazy chart loading, SSR assets and layout at 360/768/1440 px, on a desktop and a mobile Chromium project. |

- Database tests never fall back to a default database: with `NODE_ENV=test` the client requires `TEST_DATABASE_URL`.
- `check:test-wiring` fails CI when a test file is not reachable from `test:all`, so tests cannot silently stop running.
- Firefox and WebKit are opt-in: `E2E_ALL_BROWSERS=1 bunx playwright test --project=firefox --project=webkit`.

```bash
# Database-backed suites locally
export NODE_ENV=test BUN_TEST=1 TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/maet_test
bun run test:integration && bun run test:concurrency && bun run test:advanced

# End-to-end (no database, broker or secret needed)
bunx playwright install chromium
bun run test:e2e
```

<details>
<summary><b>Recorded measurements (November 2026, local Docker Postgres 16 / Redis 7)</b></summary>

Bounded load test against the production bundle (`--concurrency 20 --requests 1000`):

| Route | p50 | p95 | Statuses |
|---|---|---|---|
| `/api/health` | 2 ms | 8 ms | 200 × 200 |
| `/api/market/quotes` (cached) | 3 ms | 254 ms | 200 × 101, 429 × 99 |
| `companies.searchCompanies` | 4 ms | 35 ms | 200 × 102, 429 × 98 |
| `dataQuality.getPublicReport` | 2 ms | 7 ms | 200 × 101, 429 × 99 |

About 1,194 requests/s with no 5xx and no network errors; the 429s are the per-IP bucket (capacity 300) engaging after its burst, as designed.

Frontend bundle (gzip, initial JS a route needs before it renders): landing ≈ 154 kB; lazy-loading the chart libraries cut `/stock/$symbol` from 276 kB to 215 kB and `/payoff` from 318 kB to 212 kB.

</details>

---

## ☁️ Deployment

```mermaid
flowchart LR
    dev(["git push main"]) --> gh["GitHub"]
    gh --> ci["CI Validation Workflow"]
    gh --> vercel["Vercel Git integration<br/>bun run build → .vercel/output"]
    gh --> render["Render autodeploy<br/>render.yaml · Node 22"]
    vercel --> fe["maet-pi.vercel.app<br/>x-maet-build: sha"]
    render --> be["maet.onrender.com<br/>/api/health · /api/ready"]
    be --> sb[("Supabase Postgres<br/>transaction pooler :6543")]
    be --> up[("Upstash Redis")]
    fe -. verify-vercel.yml .-> g1{{"x-maet-build == sha"}}
    be -. deploy-render.yml .-> g2{{"/api/ready 200 for sha<br/>+ smoke-deploy --backend-only"}}
```

| Tier | Platform | Notes |
|---|---|---|
| Frontend | Vercel, root directory `src`, production alias `maet-pi.vercel.app` | Production always builds; a preview builds only when the commit message contains `[preview]` (protects the Hobby deployment quota). Previews have no `VITE_API_URL`, so they never reach production data. |
| Backend | Render web service, free plan | `cd .. && bun install && cd server && bun run build`, `node .output/server/index.mjs`, health check `/api/health`; build filter includes `shared/**` and the lockfile. |
| Database + auth | Supabase (Vercel Marketplace resource) | App uses the transaction pooler (6543); migrations use the session pooler (5432). Render has no IPv6, so the direct `db.<ref>` host is unreachable. |
| Redis | Upstash (Vercel Marketplace resource) | `rediss://` URL in `UPSTASH_REDIS_URL`. |

**Health semantics.** `GET /api/health` is liveness: it always answers 200 (Render restarts on non-2xx, which cannot fix an external outage) and reports `status` (`ok`/`degraded`), `version` and per-component `checks` (`database`, `redis`, `orchestrator`, `marketData`). `GET /api/ready` returns the same body but answers **503** unless every check passes; release gates use it.

> [!TIP]
> Production migrations run from a trusted machine, never from CI, through the session pooler, after a `pg_dump`. The full procedure, environment placement and the data-store restore runbook are in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

---

## 🔐 Security model

| Control | Implementation |
|---|---|
| Authentication | Supabase JWTs verified with `jose` against `<SUPABASE_URL>/auth/v1/.well-known/jwks.json`, issuer and audience `authenticated` checked, 5 s clock tolerance. `requireAuth` answers 401 for missing/invalid tokens and 503 when JWKS is unreachable on a cold cache. |
| Authorisation | `publicProcedure`, `protectedProcedure` (requires a user) and `adminProcedure` (requires `app_metadata.role === "admin"`, never `user_metadata`). Every paper query filters by the authenticated user; another user's run, report or replay is `NOT_FOUND`. |
| Row-level security | Defence in depth for clients that talk to Supabase directly: market tables are public `SELECT` with writes revoked; paper tables are owner-only `SELECT` with client writes revoked; the outbox is service-role only; user-owned Strategy Lab, alert and workspace tables are client read-only (`0028`); thesis child tables get owner policies through their parent (`0029`). |
| Immutable history | Fills and ledger rows are append-only by trigger (SQLSTATE `55000`). |
| Rate limiting | Token buckets on `/api/trpc`, `/api/market/*`, `/api/paper/*`, `/api/world/*` and `/api/auth/*` (SSE streams and `OPTIONS` excluded): 300 per IP refilling 5/s and 120 per user refilling 2/s; denial is 429 with `Retry-After`. tRPC batching is disabled. |
| Client IP | `cf-connecting-ip` / `true-client-ip` first (Render serves through Cloudflare), then `X-Forwarded-For` counted from the right by `TRUSTED_PROXY_HOPS`, never the client-controlled leftmost entry. |
| CORS | Exact-origin allowlist from `FRONTEND_ORIGIN`. |
| Request size | Declared bodies over 256 KiB get 413. |
| Error masking | In production, internal tRPC errors become "Internal server error" without stacks; database outages map to 503 `SERVICE_UNAVAILABLE` without leaking host or SQL; logs redact passwords, TOTP secrets, API keys and authorization/cookie/idempotency headers. |
| Secrets | Broker credentials encrypted with AES-256-GCM; only public values (`VITE_*`, the anon key) reach the browser. |
| Response headers | `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, CSP `frame-ancestors 'none'` set in `src/vite.config.ts`. |
| Orders | No code path sends an order to a broker. |

---

## ⚖️ Design decisions and trade-offs

<details>
<summary><b>Why the system is built the way it is</b></summary>

| Decision | Benefit | Cost |
|---|---|---|
| One Render web service runs the market workers and the strategy job queue in-process | Free tier, one deploy, no queue infrastructure | Single point of failure; CPU-heavy work (a synchronous `backtestV2.run`) shares the event loop with tick matching |
| Margin account (cash moves only by realised P&L and fees), 5× leverage | Shorts and simple equity maths; margin calls are meaningful | Not how a cash (CNC) account behaves; buying power is not "cash" |
| Account row lock + SERIALIZABLE + unique constraints | Strong correctness that is easy to reason about | Lower throughput per account; retries add latency under contention |
| Reject delayed quotes for execution | Fills are always against a tradable live price | Orders are refused whenever the live feed is down, and for BSE |
| Every paper fill charged at delivery rates | Never understates costs | Overstates intraday costs |
| Transactional outbox for events | Events can never disagree with committed state | At-least-once delivery that needs Redis; the UI keeps polling as a fallback |
| Pure domain logic in `shared/` | Unit-testable without I/O; paper trading, backtests and the UI use the same code | Domain types and database rows must be kept in sync |
| tRPC + Zod instead of generated clients | Shared types without code generation, runtime validation at the boundary | TypeScript-only consumers |
| Exact payoff from kinks instead of sampling | Exact breakevens and true "Unlimited" detection in O(strikes) | Only valid for piecewise-linear expiry payoffs (the before-expiry curve is mark-to-model) |
| Browser-side tradebook import | Personal financial data never leaves the tab | Large files are held in browser memory |
| Rule-based world exposure hints | Explainable and testable, every symbol checked against the shipped NSE universe | Misses anything a rule does not name |
| Build-time demo flag | Ordinary builds make no extra request and render nothing extra | A demo needs its own build |

**How it would scale beyond one instance.** Correctness would hold, because money-moving state is in PostgreSQL behind row locks, unique constraints and SERIALIZABLE transactions, so two matchers cannot double-fill. Efficiency would not: the quote store, volume tracker, risk-monitor marks, memory rate-limit buckets and SSE slots are per process, and every instance would match every tick. The next steps are the Redis rate-limit store (already implemented), a single elected matcher or partitioning by symbol, and the job runner in its own service.

</details>

---

## 🚧 Honest limitations

> [!WARNING]
> These are properties of the current code, stated so that no result is read as more than it is.

- **Backtests are not survivorship-free.** They use today's symbol lists; `universe_membership` is never populated.
- **No point-in-time fundamentals.** No ingested source supplies filing or announcement dates, so `fundamentals.filing_date` and `available_from` stay null. The `/data-quality` page reports both gaps.
- **Price-return backtests.** Yahoo's stored candles are already split-adjusted, so corporate actions are ingested and **warned about** in each backtest window but not applied, and dividends are not in returns.
- **Research-only modules.** The spread/impact execution model, point-in-time fundamentals and the shared-capital portfolio engine are covered by tests but not called by production backtests, which charge slippage as a flat bps debit.
- **NSE only for live data.** BSE symbols get no live ticks, so BSE resting orders do not fill and BSE positions are not margin-monitored live. Paper interest subscriptions are capped at 150 symbols.
- **Options chains are manual.** Chains appear only after an admin runs the ingestion mutation; there is no scheduled options ingestion.
- **Strategy deployments are disabled in the UI.** The live signal evaluator runs only as `bun run worker:evaluator`.
- **Paper outbox has no dead-letter state.** Failing events retry with backoff indefinitely.
- **Free-plan sleep.** An idle Render instance sleeps: the portfolio snapshot misses those days (gaps are counted, not filled) and queued jobs wait until it wakes.
- **No metrics exporter or tracing.** Observability is structured logs plus the health endpoints.
- **Tax figures are estimates** for a paper account: no surcharge, slabs, brought-forward losses or grandfathering.

---

## 📡 Data sources and licensing

| Source | Used for | How MAET treats it |
|---|---|---|
| Angel One SmartAPI | Live NSE quotes (REST + WebSocket), option chains | Executable for paper fills while fresh and in session |
| Yahoo Finance | Delayed quote fallback, historical candles, dividends and splits | Always labelled `delayed`; refused for paper fills by default |
| NSE | Company master, index constituents | Reference data; NSE's data policy restricts redistribution, so MAET is a research project and labels every quote with its source and delay |
| USGS, NASA EONET, GDELT, World Bank | World Monitor | Attribution kept; GDELT links out and never republishes article bodies; World Bank under CC BY 4.0 |
| TradingView | Ticker-tape widget, Lightweight Charts library | The widget is display-only and never read; the chart library (Apache-2.0) draws MAET's own data |
| OpenFreeMap | World Monitor basemap | Attribution kept |

A commercial launch would need a licensed data vendor or an exchange agreement; MAET does not sell or export data.

---

## ❓ FAQ and troubleshooting

<details>
<summary><b>The server exits with "… is required" or "Invalid environment configuration"</b></summary>

Outside `NODE_ENV=test`, every Supabase, Redis and Angel One variable listed in [Configure the environment](#2-configure-the-environment) must be set, `ANGELONE_MASTER_KEY` must be at least 32 characters and `ANGELONE_PIN` 4–8 digits.
</details>

<details>
<summary><b><code>bun run dev</code> starts but no website appears</b></summary>

The root `dev` script runs only the standalone orchestrator. Start `bun run --cwd server dev` and `bun run --cwd src dev` in two terminals.
</details>

<details>
<summary><b>The login page says "Sign-in is not configured"</b></summary>

The frontend was built without `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`. There is deliberately no fallback project. Set them and rebuild (Vite inlines them at build time).
</details>

<details>
<summary><b>My paper MARKET order is rejected</b></summary>

MARKET orders need the NSE session to be `OPEN` (09:15–15:30 IST on a trading day) and a live quote no older than `PAPER_EXECUTION_MAX_QUOTE_AGE_MS` from the order's exchange. Without Angel One credentials every quote is a delayed Yahoo quote, which is refused unless `PAPER_EXECUTION_ALLOW_DELAYED=true`. A retried request with the same idempotency key still gets its original answer after the close.
</details>

<details>
<summary><b>My LIMIT order never fills</b></summary>

Resting orders fill only on live ticks with traded volume since the previous tick, and only for NSE symbols in the live feed. An instrument's first tick after a restart only sets the volume baseline. BSE orders do not fill.
</details>

<details>
<summary><b><code>/api/ready</code> answers 503 but <code>/api/health</code> is 200</b></summary>

That is by design: health is liveness, readiness requires every dependency. Read the `checks` object in the body to see which of `database`, `redis`, `orchestrator` or `marketData` is failing.
</details>

<details>
<summary><b>Paper updates are not live; the network tab shows <code>/api/paper/stream</code> 503</b></summary>

The paper stream needs Redis. Without it events stay `PENDING` in the outbox and the UI polls instead (3 s with working orders, else 10 s).
</details>

<details>
<summary><b><code>apply-migrations.ts</code> or a database test refuses to run</b></summary>

The migration runner only migrates `MIGRATION_DATABASE_URL` (or `TEST_DATABASE_URL` with `NODE_ENV=test`), and database tests require `TEST_DATABASE_URL`. Nothing falls back to a default database, on purpose.
</details>

<details>
<summary><b>Playwright cannot find a browser</b></summary>

Run `bunx playwright install chromium` once. The suite builds the frontend itself and never reuses a running server, so a build pointed at a real backend can never be tested by mistake.
</details>

<details>
<summary><b>World Monitor says "fetched by your browser"</b></summary>

Render's network cannot reach NASA EONET or GDELT. When the server reports one of them stale with no data, the page fetches it from your browser with the same normaliser the server uses and labels it so.
</details>

<details>
<summary><b>The first request to the live site is slow</b></summary>

The Render free plan sleeps when idle; the first request wakes the instance. Queued strategy jobs also wait until it wakes.
</details>

---

## 📖 Documentation

| Document | Contents |
|---|---|
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | System context, every worker in the web process, quote / paper order / LIMIT fill / backtest request flows, module map, data model, health, security model, failure behaviour, known gaps, World Monitor |
| [docs/PAPER_TRADING_ENGINE.md](docs/PAPER_TRADING_ENGINE.md) | Accounts and generations, order lifecycle, execution gates, the fill writer, locking and retries, brackets and OCO, margin and liquidation, ledger invariants, statutory charges, idempotency, returns and tax, tradebook import |
| [docs/RESEARCH_ENGINE.md](docs/RESEARCH_ENGINE.md) | Where a backtest comes from, the runner-v3 bar loop, cost model, portfolio engine, walk-forward, metrics, corporate actions, canonical indicators, Payoff Lab, run reports |
| [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) | Production targets, health contract, release gates, smoke and load tests, Vercel preview quota, environment placement, production migrations, restore runbook, production log |

---

<div align="center">

**MAET** is built for market research, strategy research, backtesting and educational simulation.<br/>
It does not route real-money orders and does not constitute investment or financial advice.

</div>
