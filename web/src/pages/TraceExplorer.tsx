import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { searchTraces, type SearchResult } from "../api";
import { StatusBadge } from "../components/StatusBadge";

const PAGE_SIZE = 25;
const RANGES: [string, string][] = [
    ["15m", "Last 15 min"],
    ["1h", "Last hour"],
    ["24h", "Last 24 hours"],
    ["7d", "Last 7 days"],
];

function fmtTime(startNs: string): string {
    return new Date(Number(BigInt(startNs) / 1_000_000n)).toLocaleString();
}

function fmtMs(ns: number): string {
    return `${(ns / 1e6).toFixed(ns < 1e7 ? 2 : 1)} ms`;
}

const FIELD = "rounded border border-line bg-panel px-2 py-1.5 outline-none focus:border-accent";

export function TraceExplorer() {
    const [params, setParams] = useSearchParams();
    const navigate = useNavigate();

    // The URL is the source of truth, so Back from a trace keeps the filters.
    const range = params.get("range") ?? "24h";
    const service = params.get("service") ?? "";
    const errorOnly = params.get("error") === "1";
    const minMs = params.get("min_ms") ?? "";
    const page = Math.max(1, Number(params.get("page") ?? "1") || 1);

    const [draft, setDraft] = useState({ range, service, errorOnly, minMs });
    const [idInput, setIdInput] = useState("");
    const [result, setResult] = useState<SearchResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    // Keep the form in step with the URL (for example after the Back button).
    useEffect(() => {
        setDraft({ range, service, errorOnly, minMs });
    }, [range, service, errorOnly, minMs]);

    const key = params.toString();
    useEffect(() => {
        const ctrl = new AbortController();
        setLoading(true);
        setError(null);
        searchTraces({ range, service, errorOnly, minMs, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE }, ctrl.signal)
            .then((r) => {
                if (!ctrl.signal.aborted) setResult(r);
            })
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                setResult(null);
                setError(e instanceof Error ? e.message : "unknown error");
            })
            .finally(() => {
                if (!ctrl.signal.aborted) setLoading(false);
            });
        return () => ctrl.abort();
    }, [key]);

    function apply() {
        const next = new URLSearchParams();
        next.set("range", draft.range);
        if (draft.service.trim() !== "") next.set("service", draft.service.trim());
        if (draft.errorOnly) next.set("error", "1");
        if (draft.minMs.trim() !== "") next.set("min_ms", draft.minMs.trim());
        setParams(next); // no page param, so a new search starts at page 1
    }

    function goPage(p: number) {
        const next = new URLSearchParams(params);
        next.set("page", String(p));
        setParams(next);
    }

    function openById() {
        const clean = idInput.trim().toLowerCase();
        if (clean !== "") navigate(`/traces/${clean}`);
    }

    return (
        <div>
            <div className="mb-4 flex items-center gap-3">
                <h1 className="text-lg font-semibold">Trace Explorer</h1>
                <StatusBadge status="implemented" />
            </div>

            <form
                className="mb-4 flex flex-wrap items-end gap-3"
                onSubmit={(e) => {
                    e.preventDefault();
                    apply();
                }}
            >
                <label className="flex flex-col gap-1">
                    <span className="text-muted">Time range</span>
                    <select className={FIELD} value={draft.range} onChange={(e) => setDraft({ ...draft, range: e.target.value })}>
                        {RANGES.map(([value, label]) => (
                            <option key={value} value={value}>
                                {label}
                            </option>
                        ))}
                    </select>
                </label>
                <label className="flex flex-col gap-1">
                    <span className="text-muted">Service</span>
                    <input
                        className={`${FIELD} w-44`}
                        value={draft.service}
                        placeholder="exact name"
                        onChange={(e) => setDraft({ ...draft, service: e.target.value })}
                    />
                </label>
                <label className="flex flex-col gap-1">
                    <span className="text-muted">Min duration (ms)</span>
                    <input
                        className={`${FIELD} w-32`}
                        value={draft.minMs}
                        inputMode="numeric"
                        placeholder="0"
                        onChange={(e) => setDraft({ ...draft, minMs: e.target.value })}
                    />
                </label>
                <label className="flex items-center gap-2 pb-2">
                    <input
                        type="checkbox"
                        checked={draft.errorOnly}
                        onChange={(e) => setDraft({ ...draft, errorOnly: e.target.checked })}
                    />
                    <span>Errors only</span>
                </label>
                <button type="submit" className="cursor-pointer rounded border border-line bg-panel px-3 py-1.5 hover:border-accent">
                    Search
                </button>
            </form>

            {error && (
                <div className="mb-4 rounded border border-danger/60 p-3">
                    <p className="error">{error}</p>
                    <p className="mt-1 text-muted">Check that the API (port 4320) and ClickHouse are running.</p>
                </div>
            )}

            {loading && !result && (
                <div className="animate-pulse space-y-2" aria-label="Loading traces">
                    {[0, 1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-7 rounded bg-panel" />
                    ))}
                </div>
            )}

            {result && result.traces.length === 0 && (
                <p className="text-muted">
                    No traces match. Try a wider time range, or remove a filter. Data older than 7 days is deleted (TTL).
                </p>
            )}

            {result && result.traces.length > 0 && (
                <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
                    <table className="w-full min-w-[760px] border-collapse text-left">
                        <thead>
                            <tr className="border-b border-line text-muted">
                                <th className="py-1.5 pr-3 font-normal">Start</th>
                                <th className="py-1.5 pr-3 font-normal">First span</th>
                                <th className="py-1.5 pr-3 font-normal">Services</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Spans</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Errors</th>
                                <th className="py-1.5 text-right font-normal">Duration</th>
                            </tr>
                        </thead>
                        <tbody>
                            {result.traces.map((t) => (
                                <tr
                                    key={t.trace_id}
                                    className="cursor-pointer border-b border-line hover:bg-panel"
                                    onClick={() => navigate(`/traces/${t.trace_id}`)}
                                >
                                    <td className="whitespace-nowrap py-1.5 pr-3">
                                        <Link
                                            to={`/traces/${t.trace_id}`}
                                            className="hover:text-accent"
                                            onClick={(e) => e.stopPropagation()}
                                        >
                                            {fmtTime(t.start_ns)}
                                        </Link>
                                    </td>
                                    <td className="max-w-64 truncate py-1.5 pr-3" title={t.root_name}>
                                        {t.root_name}
                                    </td>
                                    <td className="py-1.5 pr-3 text-muted">{t.services.join(", ")}</td>
                                    <td className="py-1.5 pr-3 text-right">{t.span_count}</td>
                                    <td className={`py-1.5 pr-3 text-right ${t.error_count > 0 ? "text-danger" : "text-muted"}`}>
                                        {t.error_count}
                                    </td>
                                    <td className="whitespace-nowrap py-1.5 text-right">{fmtMs(t.duration_ns)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>

                    <div className="mt-3 flex items-center gap-3">
                        <button
                            disabled={page <= 1}
                            onClick={() => goPage(page - 1)}
                            className="cursor-pointer rounded border border-line bg-panel px-3 py-1 enabled:hover:border-accent disabled:cursor-default disabled:opacity-40"
                        >
                            Prev
                        </button>
                        <span className="text-muted">Page {page}</span>
                        <button
                            disabled={!result.has_more}
                            onClick={() => goPage(page + 1)}
                            className="cursor-pointer rounded border border-line bg-panel px-3 py-1 enabled:hover:border-accent disabled:cursor-default disabled:opacity-40"
                        >
                            Next
                        </button>
                    </div>
                </div>
            )}

            <section className="mt-8 border-t border-line pt-4">
                <h2 className="mb-2 font-medium">Open by trace ID</h2>
                <form
                    className="flex gap-2"
                    onSubmit={(e) => {
                        e.preventDefault();
                        openById();
                    }}
                >
                    <input
                        value={idInput}
                        onChange={(e) => setIdInput(e.target.value)}
                        placeholder="trace id (32 hex)"
                        className={`${FIELD} w-96 max-w-full`}
                    />
                    <button type="submit" className="cursor-pointer rounded border border-line bg-panel px-3 py-1.5 hover:border-accent">
                        Open
                    </button>
                </form>
            </section>
        </div>
    );
}