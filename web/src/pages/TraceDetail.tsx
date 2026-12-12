import { useEffect, useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { fetchTrace, type Trace } from "../api";
import { Waterfall } from "../Waterfall";

function Skeleton() {
    return (
        <div className="animate-pulse space-y-2" aria-label="Loading trace">
            {[0, 1, 2, 3].map((i) => (
                <div key={i} className="h-6 rounded bg-panel" style={{ marginLeft: i * 14 }} />
            ))}
        </div>
    );
}

export function TraceDetail() {
    const { id = "" } = useParams();
    const navigate = useNavigate();
    const [trace, setTrace] = useState<Trace | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const ctrl = new AbortController();
        setLoading(true);
        setError(null);
        setTrace(null);
        fetchTrace(id, ctrl.signal)
            .then((t) => {
                if (!ctrl.signal.aborted) setTrace(t);
            })
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                setError(e instanceof Error ? e.message : "unknown error");
            })
            .finally(() => {
                if (!ctrl.signal.aborted) setLoading(false);
            });
        return () => ctrl.abort(); // cancels the request when the id changes or the page closes
    }, [id]);

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-baseline gap-3">
                <Link
                    to="/traces"
                    className="text-muted hover:text-fg"
                    onClick={(e) => {
                        // Keep the Explorer filters: go back in history if we came from the app.
                        // location.key is "default" only on the first page load of the tab.
                        if (window.history.state?.idx > 0) {
                            e.preventDefault();
                            navigate(-1);
                        }
                    }}
                >
                    &larr; Traces
                </Link>
                <h1 className="text-lg font-semibold">Trace</h1>
                <code className="break-all text-xs text-muted">{id}</code>
            </div>

            {loading && <Skeleton />}
            {error && (
                <div className="rounded border border-danger/60 p-3">
                    <p className="error">{error}</p>
                    <p className="mt-1 text-muted">Check the ID, or that the API (port 4320) and ClickHouse are running.</p>
                </div>
            )}
            {trace && (
                <div className="overflow-x-auto">
                    <div className="min-w-180">
                        <Waterfall trace={trace} />
                    </div>
                </div>
            )}
        </div>
    );
}