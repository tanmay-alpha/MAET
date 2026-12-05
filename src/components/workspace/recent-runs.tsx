import { formatIst } from "@/components/data-quality/badges";
import { useResearchWorkspace } from "@/hooks/use-research-workspace";

export function RecentRuns() {
  const { recentRuns, recentRunsLoading, recentRunsError } = useResearchWorkspace();

  return (
    <section className="border border-border bg-panel">
      <h2 className="border-b border-border px-3 py-2 text-sm font-semibold">Recent screener runs</h2>
      {recentRunsLoading ? (
        <p role="status" className="px-3 py-2.5 text-xs text-muted-foreground">Loading recent runs…</p>
      ) : recentRunsError ? (
        <p role="alert" className="px-3 py-2.5 text-xs text-bear">
          Recent runs unavailable: {recentRunsError instanceof Error ? recentRunsError.message : "account storage could not be reached"}
        </p>
      ) : recentRuns.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">No screener runs recorded yet.</p>
      ) : (
        <table className="w-full text-xs">
          <tbody>
            {recentRuns.map((run) => (
              <tr key={run.id} className="border-b border-border/60 last:border-0">
                <td className="px-3 py-1.5 font-mono text-muted-foreground">{run.id.slice(0, 8)}</td>
                <td className="px-3 py-1.5 font-mono text-muted-foreground">{formatIst(run.runStartedAt)}</td>
                <td className="px-3 py-1.5 text-right font-mono tabular-nums">
                  {run.matchCount === null || run.matchCount === undefined
                    ? "—"
                    : `${run.matchCount.toLocaleString("en-IN")} ${run.matchCount === 1 ? "match" : "matches"}`}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
