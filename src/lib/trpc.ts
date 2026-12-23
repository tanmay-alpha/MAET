import { useQuery as useReactQuery, useMutation as useReactMutation } from "@tanstack/react-query";
import { getCurrentAccessToken } from "./auth-token";
import { apiUrl } from "./api-url";
import type {
  PaperOrderCommandInput,
  PaperTradingState,
  PaperOrderRow,
  PaperFillRow,
  MatchingReceipt,
  PaperAccountRow,
} from "../../server/modules/paper-trading/contracts";
import type {
  GetLatestOptionChainInput,
  LatestOptionChainResponse,
  ListPersistedOptionExpiriesInput,
  PersistedOptionExpiryView,
} from "../../server/modules/options/contracts";
import type {
  PeerComparisonRequest,
  PeerComparisonResult,
} from "../../server/modules/peers/contracts";
import type {
  BreadthOverview,
  HeatmapResult,
  HeatmapCell,
} from "../../server/modules/market-breadth/service";
import type {
  AlertView,
  AlertTriggerView,
  AlertNotificationView,
  CreateAlertInput,
  CreatableAlertType,
  AlertMode,
} from "../../server/modules/alerts/contracts";
import type { CreateBacktestJobInput, CreateSweepInput, CreateWalkForwardInput } from "@shared/strategy/contracts";
import type {
  BacktestJobView,
  SweepResultView,
  SweepView,
  WalkForwardRunView,
  WalkForwardWindowView,
} from "./strategy-jobs";
import type { SweepRobustness } from "../../server/modules/strategy-optimisation/sweep-robustness";
import type { PaperLedgerPage } from "./paper-ledger";
import type { DailyPipelineResult } from "../../server/workers/ingestion-engine/pipelines/daily-pipeline";
import type { CorporateActionIngestionResult } from "../../server/modules/corporate-actions/ingest";

/** What the admin ingestion triggers report about the ingestion_runs row they wrote. */
export type IngestionRunSummary = Pick<
  DailyPipelineResult,
  "runId" | "status" | "symbolsAttempted" | "symbolsSucceeded" | "symbolsFailed" | "recordsInserted" | "durationMs"
>;
import type {
  DataQualityReport,
  DataQualityUniverse,
  IngestionBatchView,
  ReliabilityReport,
} from "../../server/modules/data-quality/contracts";

export type {
  BreadthOverview,
  HeatmapResult,
  HeatmapCell,
  AlertView,
  AlertTriggerView,
  AlertNotificationView,
  CreateAlertInput,
  CreatableAlertType,
  AlertMode,
};

export class AuthenticationError extends Error {
  constructor(message = "AUTHENTICATION_REQUIRED") {
    super(message);
    this.name = "AuthenticationError";
  }
}

/** React Query retry policy: up to 3 retries, but none once the server rejected the session. */
export function retryUnlessUnauthenticated(failureCount: number, error: unknown): boolean {
  return !(error instanceof AuthenticationError) && failureCount < 3;
}

// Attaches the session token when there is one. Public procedures work signed out; a
// protected procedure answers 401, which surfaces as AuthenticationError.
async function fetchTrpc(url: string, options: RequestInit = {}): Promise<Response> {
  const send = (accessToken: string | null) =>
    fetch(url, {
      ...options,
      headers: {
        ...(options.headers as Record<string, string> | undefined),
        ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      },
    });

  const token = await getCurrentAccessToken();
  let res = await send(token);
  if (res.status === 401 && token) {
    // The token may have expired in flight; retry once with a refreshed one.
    const refreshedToken = await getCurrentAccessToken();
    if (refreshedToken && refreshedToken !== token) res = await send(refreshedToken);
  }
  if (res.status === 401) throw new AuthenticationError();
  return res;
}

/**
 * A failed tRPC call; `code` is the tRPC error code (e.g. "TOO_MANY_REQUESTS") when the server sent one.
 * `message` is safe to show to users; `detail` keeps the server's raw text for debugging.
 */
export class TrpcRequestError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly code: string | undefined,
    readonly detail: string = message,
  ) {
    super(message);
    this.name = "TrpcRequestError";
  }
}

export const SERVICE_UNAVAILABLE_MESSAGE = "The service is temporarily unavailable. Try again in a moment.";
export const REQUEST_FAILED_MESSAGE = "The server couldn't complete this request. Try again in a moment.";
export const UNSUPPORTED_REQUEST_MESSAGE = "This feature isn't available on the server right now. Refresh the page and try again.";
export const PAYLOAD_TOO_LARGE_MESSAGE = "This request is too large to send. Reduce its size and try again.";

/** Shown for a rate-limited request without a tRPC message (the API middleware answers 429 before tRPC runs). */
export function rateLimitedMessage(retryAfterSeconds: number | undefined): string {
  return retryAfterSeconds
    ? `Too many requests. Wait ${retryAfterSeconds} second${retryAfterSeconds === 1 ? "" : "s"} and try again.`
    : "Too many requests. Wait a moment and try again.";
}

// Codes whose messages the server writes for the user (validation, limits, state conflicts).
const USER_FACING_CODES: Record<string, true> = {
  BAD_REQUEST: true,
  CONFLICT: true,
  FORBIDDEN: true,
  PRECONDITION_FAILED: true,
  TOO_MANY_REQUESTS: true,
  NOT_FOUND: true,
  PAYLOAD_TOO_LARGE: true,
  UNPROCESSABLE_CONTENT: true,
};

/** The message to show for a failed call: the server's own text for user-facing errors, plain language otherwise. */
function userFacingTrpcMessage(
  httpStatus: number,
  code: string | undefined,
  serverMessage: string | undefined,
  retryAfterSeconds: number | undefined,
): string {
  // tRPC's own routing error (client/server version skew), not a missing resource.
  if (serverMessage && /procedure on path/u.test(serverMessage)) return UNSUPPORTED_REQUEST_MESSAGE;
  if (code && USER_FACING_CODES[code] && serverMessage) return serverMessage;
  // Middleware rejections (rate limit, body size) carry no tRPC code; say what the user can do about them.
  if (httpStatus === 429) return rateLimitedMessage(retryAfterSeconds);
  if (httpStatus === 413) return PAYLOAD_TOO_LARGE_MESSAGE;
  if (code === "SERVICE_UNAVAILABLE" || code === "TIMEOUT" || httpStatus === 502 || httpStatus === 503 || httpStatus === 504) {
    return SERVICE_UNAVAILABLE_MESSAGE;
  }
  return REQUEST_FAILED_MESSAGE;
}

async function toRequestError(res: Response, fallback: string): Promise<TrpcRequestError> {
  const errorData = (await res.json().catch(() => ({}))) as { error?: { message?: string; data?: { code?: string } } };
  const code = errorData.error?.data?.code;
  const detail = errorData.error?.message || `${fallback}: ${res.status} ${res.statusText}`;
  const retryAfter = Number(res.headers.get("retry-after"));
  const retryAfterSeconds = Number.isInteger(retryAfter) && retryAfter > 0 ? retryAfter : undefined;
  return new TrpcRequestError(
    userFacingTrpcMessage(res.status, code, errorData.error?.message, retryAfterSeconds),
    res.status,
    code,
    detail,
  );
}

async function trpcQuery<T>(path: string, queryParams?: Record<string, any>): Promise<T> {
  let url = apiUrl(`/api/trpc/${path}`);
  if (queryParams) {
    const search = new URLSearchParams();
    search.set("input", JSON.stringify(queryParams));
    const queryString = search.toString();
    if (queryString) url += `?${queryString}`;
  }

  const res = await fetchTrpc(url);
  if (!res.ok) throw await toRequestError(res, "tRPC query failed");
  const json = (await res.json()) as { result: { data: T } };
  return json.result.data;
}

async function trpcMutation<TInput, TOutput>(path: string, input: TInput): Promise<TOutput> {
  const res = await fetchTrpc(apiUrl(`/api/trpc/${path}`), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw await toRequestError(res, "tRPC mutation failed");
  const json = (await res.json()) as { result: { data: TOutput } };
  return json.result.data;
}

export function createQueryProcedure<TInput = void, TOutput = any>(path: string) {
  return {
    query: (input?: TInput): Promise<TOutput> => trpcQuery<TOutput>(path, input as Record<string, any>),
    useQuery: (input?: TInput, options?: any) =>
      useReactQuery<TOutput>({
        queryKey: [path, input],
        queryFn: () => trpcQuery<TOutput>(path, input as Record<string, any>),
        ...(options ?? {}),
      }),
  };
}

function createMutationProcedure<TInput = void, TOutput = any>(path: string) {
  return {
    mutate: (input: TInput, options?: any): Promise<TOutput> => trpcMutation<TInput, TOutput>(path, input),
    useMutation: (options?: any) =>
      useReactMutation<TOutput, Error, TInput>({
        mutationFn: (input: TInput) => trpcMutation<TInput, TOutput>(path, input),
        ...(options ?? {}),
      }),
  };
}

export interface PlaceOrderResult {
  order: PaperOrderRow;
  receipt?: MatchingReceipt;
  fills?: PaperFillRow[];
}

export interface ResetAccountResult {
  account: PaperAccountRow;
  success: boolean;
}

export type WorkspaceExchange = "NSE" | "BSE";

export interface WorkspaceWatchlistItem {
  id: string;
  symbol: string;
  exchange: WorkspaceExchange;
  note: string | null;
  position: number;
  createdAt: string;
}

export interface WorkspaceWatchlistRecord {
  id: string;
  name: string;
  description: string | null;
  isPinned: boolean;
  position: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceWatchlist extends WorkspaceWatchlistRecord {
  items: WorkspaceWatchlistItem[];
}

export interface WorkspaceSavedScreener {
  id: string;
  name: string;
  description: string | null;
  universe: string;
  criteria: unknown;
  isPinned: boolean;
  isArchived: boolean;
  createdAt: string;
  updatedAt: string;
  lastRunAt: string | null;
}

export interface WorkspaceSavedScreenerRun {
  id: string;
  screenerId: string;
  runStartedAt: string;
  runCompletedAt: string | null;
  matchCount: number | null;
  symbols: string[];
  errorMessage: string | null;
  createdAt: string;
}

export const trpc = {
  options: {
    listExpiries: createQueryProcedure<ListPersistedOptionExpiriesInput, PersistedOptionExpiryView[]>("options.listExpiries"),
    getLatestChain: createQueryProcedure<GetLatestOptionChainInput, LatestOptionChainResponse>("options.getLatestChain"),
  },
  paperTrading: {
    getState: {
      query: (): Promise<PaperTradingState> =>
        trpcQuery<PaperTradingState>("paperTrading.getState"),
    },
    placeOrder: {
      mutate: (input: PaperOrderCommandInput): Promise<PlaceOrderResult> =>
        trpcMutation<PaperOrderCommandInput, PlaceOrderResult>("paperTrading.placeOrder", input),
    },
    cancelOrder: {
      mutate: (input: { orderId: string }): Promise<{ success: boolean }> =>
        trpcMutation<{ orderId: string }, { success: boolean }>("paperTrading.cancelOrder", input),
    },
    resetAccount: {
      mutate: (input?: { confirmation?: boolean }): Promise<ResetAccountResult> =>
        trpcMutation<{ confirmation?: boolean }, ResetAccountResult>("paperTrading.resetAccount", input ?? { confirmation: true }),
    },
    // Each list procedure pages newest first; nextCursor is null on the last page.
    listOrders: {
      query: (input?: { generation?: number; limit?: number; cursor?: string }): Promise<{ orders: PaperOrderRow[]; nextCursor: string | null }> =>
        trpcQuery("paperTrading.listOrders", input),
    },
    listFills: {
      query: (input?: { generation?: number; limit?: number; cursor?: string }): Promise<{ fills: PaperFillRow[]; nextCursor: string | null }> =>
        trpcQuery("paperTrading.listFills", input),
    },
    listLedger: {
      query: (input?: { generation?: number; limit?: number; cursor?: string }): Promise<PaperLedgerPage> =>
        trpcQuery<PaperLedgerPage>("paperTrading.listLedger", input),
    },
  },
  tradeTheses: {
    list: createQueryProcedure<void, any[]>("tradeTheses.list"),
  },
  workspace: {
    getOverview: {
      query: (): Promise<{ watchlistCount: number; screenerCount: number; unreadNotifications: number }> =>
        trpcQuery("workspace.getOverview"),
    },
    listWatchlists: {
      query: (input?: { limit?: number }): Promise<{ items: WorkspaceWatchlist[] }> =>
        trpcQuery("workspace.listWatchlists", input),
    },
    createWatchlist: {
      mutate: (input: { name: string }): Promise<WorkspaceWatchlistRecord> =>
        trpcMutation("workspace.createWatchlist", input),
    },
    renameWatchlist: {
      mutate: (input: { watchlistId: string; name: string }): Promise<WorkspaceWatchlistRecord> =>
        trpcMutation("workspace.renameWatchlist", input),
    },
    deleteWatchlist: {
      mutate: (input: { watchlistId: string }): Promise<{ success: true }> =>
        trpcMutation("workspace.deleteWatchlist", input),
    },
    addWatchlistItem: {
      mutate: (input: { watchlistId: string; symbol: string; exchange?: WorkspaceExchange }): Promise<WorkspaceWatchlistItem> =>
        trpcMutation("workspace.addWatchlistItem", input),
    },
    removeWatchlistItem: {
      mutate: (input: { itemId: string }): Promise<{ success: true }> =>
        trpcMutation("workspace.removeWatchlistItem", input),
    },
    updateWatchlistItemNote: {
      mutate: (input: { itemId: string; note: string | null }): Promise<WorkspaceWatchlistItem> =>
        trpcMutation("workspace.updateWatchlistItemNote", input),
    },
    reorderWatchlistItems: {
      mutate: (input: { items: Array<{ itemId: string; position: number }> }): Promise<{ success: true }> =>
        trpcMutation("workspace.reorderWatchlistItems", input),
    },
    listSavedScreeners: {
      query: (): Promise<WorkspaceSavedScreener[]> => trpcQuery("workspace.listSavedScreeners"),
    },
    saveScreener: {
      mutate: (input: { name: string; criteria: Record<string, unknown>; description?: string }): Promise<WorkspaceSavedScreener> =>
        trpcMutation("workspace.saveScreener", input),
    },
    updateScreener: {
      mutate: (input: { screenerId: string; name?: string; criteria?: Record<string, unknown> }): Promise<WorkspaceSavedScreener> =>
        trpcMutation("workspace.updateScreener", input),
    },
    deleteScreener: {
      mutate: (input: { screenerId: string }): Promise<{ success: true }> =>
        trpcMutation("workspace.deleteScreener", input),
    },
    runSavedScreener: {
      mutate: (input: { screenerId: string }): Promise<never> =>
        trpcMutation("workspace.runSavedScreener", input),
    },
    listRecentRuns: {
      query: (input?: { limit?: number }): Promise<WorkspaceSavedScreenerRun[]> =>
        trpcQuery("workspace.listRecentRuns", input),
    },
  },
  alertsEngine: {
    listAlerts: {
      query: (): Promise<{ items: AlertView[] }> => trpcQuery("alertsEngine.listAlerts"),
    },
    listTriggerHistory: {
      query: (input?: { limit?: number }): Promise<{ items: AlertTriggerView[] }> =>
        trpcQuery("alertsEngine.listTriggerHistory", input),
    },
    listNotifications: {
      query: (input?: { limit?: number }): Promise<{ items: AlertNotificationView[] }> =>
        trpcQuery("alertsEngine.listNotifications", input),
    },
    markNotificationRead: {
      mutate: (input: { notificationId: string }): Promise<{ success: boolean }> =>
        trpcMutation("alertsEngine.markNotificationRead", input),
    },
    dismissNotification: {
      mutate: (input: { notificationId: string }): Promise<{ success: boolean }> =>
        trpcMutation("alertsEngine.dismissNotification", input),
    },
    createAlert: {
      mutate: (input: CreateAlertInput): Promise<AlertView> =>
        trpcMutation("alertsEngine.createAlert", input),
    },
    toggleAlert: {
      mutate: (input: { alertId: string; enabled: boolean }): Promise<AlertView> =>
        trpcMutation("alertsEngine.toggleAlert", input),
    },
    rearmAlert: {
      mutate: (input: { alertId: string }): Promise<AlertView> =>
        trpcMutation("alertsEngine.rearmAlert", input),
    },
    deleteAlert: {
      mutate: (input: { alertId: string }): Promise<{ success: boolean }> =>
        trpcMutation("alertsEngine.deleteAlert", input),
    },
  },
  analysis: {
    getStockScorecard: {
      query: (input: { symbol: string }): Promise<any> => trpcQuery("analysis.getStockScorecard", input),
    },
  },
  companies: {
    getPeerComparison: {
      query: (input: PeerComparisonRequest): Promise<PeerComparisonResult> =>
        trpcQuery<PeerComparisonResult>("companies.getPeerComparison", input as Record<string, any>),
    },
  },
  marketBreadth: {
    getOverview: {
      query: (input?: { universe?: string }): Promise<BreadthOverview> =>
        trpcQuery<BreadthOverview>("marketBreadth.getOverview", input),
    },
    getHeatmapCells: {
      query: (input?: { universe?: string }): Promise<HeatmapResult> =>
        trpcQuery<HeatmapResult>("marketBreadth.getHeatmapCells", input),
    },
  },
  screenerDsl: {
    parseAndCompile: {
      mutate: (input: { natural: string }): Promise<any> => trpcMutation("screenerDsl.parseAndCompile", input),
    },
  },
  backtestV2: {
    run: {
      mutate: (input: any): Promise<any> => trpcMutation("backtestV2.run", input),
    },
    listRuns: {
      query: (input?: { limit?: number }): Promise<{ runs: any[] }> => trpcQuery("backtestV2.listRuns", input),
    },
    getRun: {
      query: (input: { runId: string }): Promise<any> => trpcQuery("backtestV2.getRun", input),
    },
    deleteRun: {
      mutate: (input: { runId: string }): Promise<any> => trpcMutation("backtestV2.deleteRun", input),
    },
    compareRuns: {
      query: (input: { runIds: string[] }): Promise<any> => trpcQuery("backtestV2.compareRuns", input),
    },
  },
  dataQuality: {
    getPublicReport: {
      query: (input?: { universe?: DataQualityUniverse }): Promise<DataQualityReport> =>
        trpcQuery("dataQuality.getPublicReport", input),
    },
    getReliability: {
      query: (): Promise<ReliabilityReport> => trpcQuery("dataQuality.getReliability"),
    },
    getOverview: {
      query: (): Promise<{ recentBatches: IngestionBatchView[] }> => trpcQuery("dataQuality.getOverview"),
    },
    retryBatch: {
      mutate: (input: { batchId: string }): Promise<unknown> => trpcMutation("dataQuality.retryBatch", input),
    },
  },
  ingestion: {
    triggerRun: createMutationProcedure<
      { source: "yahoo-history"; symbols: string[] },
      { runId: string; status: string; symbols: string[]; result: DailyPipelineResult }
    >("ingestion.triggerRun"),
    triggerCorporateActions: createMutationProcedure<{ symbols?: string[] } | void, CorporateActionIngestionResult>(
      "ingestion.triggerCorporateActions",
    ),
  },
  capabilities: {
    get: {
      query: (): Promise<{ capabilities: any[]; demoMode: boolean }> => trpcQuery("capabilities.get"),
    },
  },
  // ============================================================
  // Phase 3 — Strategy Lab
  // ============================================================
  strategyDefinitions: {
    list: createQueryProcedure<{ limit?: number }, { strategies: any[] }>("strategyDefinitions.list"),
    get: createQueryProcedure<{ strategyId: string }, { strategy: any; versions: any[] }>("strategyDefinitions.get"),
    create: createMutationProcedure<any, { strategy: any }>("strategyDefinitions.create"),
    update: createMutationProcedure<any, { strategy: any }>("strategyDefinitions.update"),
    createVersion: createMutationProcedure<{ strategyId: string; changeNote?: string }, { version: any }>("strategyDefinitions.createVersion"),
    archive: createMutationProcedure<{ strategyId: string }, { archived: boolean }>("strategyDefinitions.archive"),
  },
  strategyBacktests: {
    createJob: createMutationProcedure<CreateBacktestJobInput, { job: BacktestJobView }>("strategyBacktests.createJob"),
    getJob: createQueryProcedure<{ jobId: string }, { job: BacktestJobView; snapshot: any | null }>("strategyBacktests.getJob"),
    cancelJob: createMutationProcedure<{ jobId: string }, { requested: boolean }>("strategyBacktests.cancelJob"),
    listJobs: createQueryProcedure<{ strategyVersionId?: string; limit?: number }, { jobs: BacktestJobView[] }>("strategyBacktests.listJobs"),
    getTrades: createQueryProcedure<{ jobId: string }, { trades: any[] }>("strategyBacktests.getTrades"),
    getEquityCurve: createQueryProcedure<{ jobId: string }, { points: any[] }>("strategyBacktests.getEquityCurve"),
    compareJobs: createQueryProcedure<{ jobIds: string[] }, { snapshots: any[] }>("strategyBacktests.compareJobs"),
    getPerformance: createQueryProcedure<{ jobId: string }, { snapshot: any | null }>("strategyBacktests.getPerformance"),
  },
  strategyOptimisation: {
    createSweep: createMutationProcedure<CreateSweepInput, { sweep: SweepView }>("strategyOptimisation.createSweep"),
    getSweep: createQueryProcedure<{ sweepId: string }, { sweep: SweepView; results: SweepResultView[]; robustness: SweepRobustness | null }>("strategyOptimisation.getSweep"),
    listSweeps: createQueryProcedure<{ strategyId: string }, { sweeps: SweepView[] }>("strategyOptimisation.listSweeps"),
    cancelSweep: createMutationProcedure<{ sweepId: string }, { cancelled: boolean }>("strategyOptimisation.cancelSweep"),
    createWalkForward: createMutationProcedure<CreateWalkForwardInput, { run: WalkForwardRunView }>("strategyOptimisation.createWalkForward"),
    getWalkForward: createQueryProcedure<{ runId: string }, { run: WalkForwardRunView; windows: WalkForwardWindowView[] }>("strategyOptimisation.getWalkForward"),
    listWalkForwards: createQueryProcedure<{ strategyId: string }, { runs: WalkForwardRunView[] }>("strategyOptimisation.listWalkForwards"),
  },
  strategyReplay: {
    create: createMutationProcedure<{ symbol: string; timeframe: string; startTimestamp: string; initialCapital?: number }, { session: any }>("strategyReplay.create"),
    step: createMutationProcedure<{ sessionId: string }, { bar: any | null; endOfData: boolean; barsRevealed: number }>("strategyReplay.step"),
    getState: createQueryProcedure<{ sessionId: string }, { session: any; bars: any[] }>("strategyReplay.getState"),
    reset: createMutationProcedure<{ sessionId: string }, { reset: boolean }>("strategyReplay.reset"),
    close: createMutationProcedure<{ sessionId: string }, { closed: boolean }>("strategyReplay.close"),
    list: createQueryProcedure<void, { sessions: any[] }>("strategyReplay.list"),
  },
  strategyDeployments: {
    list: createQueryProcedure<void, { deployments: any[] }>("strategyDeployments.list"),
    get: createQueryProcedure<{ deploymentId: string }, { deployment: any; signals: any[] }>("strategyDeployments.get"),
    create: createMutationProcedure<any, { deployment: any }>("strategyDeployments.create"),
    activate: createMutationProcedure<{ deploymentId: string }, { activated: boolean }>("strategyDeployments.activate"),
    pause: createMutationProcedure<{ deploymentId: string }, { paused: boolean }>("strategyDeployments.pause"),
    stop: createMutationProcedure<{ deploymentId: string }, { stopped: boolean }>("strategyDeployments.stop"),
    toggleKillSwitch: createMutationProcedure<{ deploymentId: string; enabled: boolean }, { killSwitch: boolean }>("strategyDeployments.toggleKillSwitch"),
    updateRiskLimits: createMutationProcedure<{ deploymentId: string; riskLimits: any }, { updated: boolean }>("strategyDeployments.updateRiskLimits"),
    getSignals: createQueryProcedure<{ deploymentId: string; limit?: number }, { signals: any[] }>("strategyDeployments.getSignals"),
    getDecisions: createQueryProcedure<{ deploymentId: string; limit?: number }, { decisions: any[] }>("strategyDeployments.getDecisions"),
    confirmProposal: createMutationProcedure<{ decisionId: string }, any>("strategyDeployments.confirmProposal"),
  },
};
