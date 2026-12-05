import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useResearchWorkspace } from "@/hooks/use-research-workspace";

export function SavedScreeners() {
  const { savedScreeners, savedScreenersLoading, savedScreenersError, deleteScreener } = useResearchWorkspace();
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  const remove = async (screenerId: string) => {
    setDeletingId(screenerId);
    setDeleteError(null);
    try {
      await deleteScreener(screenerId);
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : "The saved screener could not be deleted");
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className="border border-border bg-panel">
      <h2 className="border-b border-border px-3 py-2 text-sm font-semibold">Saved screeners</h2>
      {deleteError && <p role="alert" className="border-b border-border px-3 py-2 text-xs text-bear">{deleteError}</p>}
      {savedScreenersLoading ? (
        <p role="status" className="px-3 py-2.5 text-xs text-muted-foreground">Loading saved screeners…</p>
      ) : savedScreenersError ? (
        <p role="alert" className="px-3 py-2.5 text-xs text-bear">
          Saved screeners unavailable: {savedScreenersError instanceof Error ? savedScreenersError.message : "account storage could not be reached"}
        </p>
      ) : savedScreeners.length === 0 ? (
        <p className="px-3 py-2.5 text-xs text-muted-foreground">
          None yet. Save a view from the <Link to="/screener" className="text-primary hover:underline">screener</Link>.
        </p>
      ) : (
        <ul>
          {savedScreeners.map((screener) => (
            <li key={screener.id} className="flex items-center justify-between gap-3 border-b border-border/60 px-3 py-2 last:border-0">
              <div className="min-w-0">
                <p className="truncate text-sm">{screener.name}</p>
                {screener.description && <p className="truncate text-xs text-muted-foreground">{screener.description}</p>}
              </div>
              <button
                type="button"
                onClick={() => void remove(screener.id)}
                disabled={deletingId !== null}
                aria-label={`Delete saved screener ${screener.name}`}
                className="shrink-0 text-xs text-muted-foreground hover:text-bear disabled:opacity-40"
              >
                {deletingId === screener.id ? "Deleting…" : "Delete"}
              </button>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
