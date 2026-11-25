import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchOverview, type Overview as OverviewData } from "../api";
import { StatusBadge } from "../components/StatusBadge";

const RANGES: [string, string][] = [
    ["15m", "Last 15 min"],
    ["1h", "Last hour"],
    ["24h", "Last 24 hours"],
    ["7d", "Last 7 days"],
];

// null means "no data", which must not be shown as 0.
function fmtDuration(ns: number | null): string {
    if (ns === null) return "n/a";
    const ms = ns / 1e6;
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
}

// start_ns is text because unix nanoseconds do not fit a JS number, so convert with BigInt.
function fmtTime(startNs: string): string {
    return new Date(Number(BigInt(startNs) / 1_000_000n)).toLocaleString();
}

function Card({ label, value, sub }: { label: string; value: string; sub?: string }) {
    return (
        <div className="rounded border border-line bg-panel p-3">
            <div className="text-muted">{label}</div>
            <div className="mt-1 text-xl font-semibold">{value}</div>
            {sub && <div className="mt-0.5 text-xs text-muted">{sub}</div>}
        </div>
    );
}

export function Overview() {
    const [params, setParams] = useSearchParams();
    const range = params.get("range") ?? "7d"; // 7d default: the real demo data is days old, 24h would show nothing

    const [data, setData] = useState<OverviewData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const ctrl = new AbortController(); // lets us cancel the request if the range changes quickly
        setLoading(true);
        setError(null);
        fetchOverview(range, ctrl.signal)
            .then((d) => {
                if (!ctrl.signal.aborted) setData(d);
            })
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                setData(null);
                setError(e instanceof Error ? e.message : "unknown error");
            })
            .finally(() => {
                if (!ctrl.signal.aborted) setLoading(false);
            });
        return () => ctrl.abort();
    }, [range]);

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-center gap-3">
                <h1 className="text-lg font-semibold">Overview</h1>
                <StatusBadge status="partial" />
                <select
                    className="rounded border border-line bg-panel px-2 py-1.5 outline-none focus:border-accent"
                    value={range}
                    onChange={(e) => setParams({ range: e.target.value })}
                >
                    {RANGES.map(([value, label]) => (
                        <option key={value} value={value}>
                            {label}
                        </option>
                    ))}
                </select>
            </div>

            <p className="mb-4 max-w-3xl rounded border border-line p-3 text-muted">
                Numbers come from whatever is stored in ClickHouse. That includes synthetic benchmark traces, hand-made
                test traces and demo traffic mixed together, so they say nothing about real production behaviour.
                Latency here means the whole trace duration (first span start to last span end), not one service.
            </p>

            {error && (
                <div className="mb-4 rounded border border-danger/60 p-3">
                    <p className="error">{error}</p>
                    <p className="mt-1 text-muted">Check that the API (port 4320) and ClickHouse are running.</p>
                </div>
            )}

            {loading && !data && (
                <div className="grid animate-pulse grid-cols-2 gap-3 md:grid-cols-5" aria-label="Loading overview">
                    {[0, 1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-20 rounded bg-panel" />
                    ))}
                </div>
            )}

            {data && data.traces === 0 && (
                <p className="text-muted">No traces in this time range. Try a wider range (data older than 7 days is deleted).</p>
            )}

            {data && data.traces > 0 && (
                <div className={loading ? "opacity-60" : ""}>
                    <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                        <Card label="Traces" value={data.traces.toLocaleString()} />
                        <Card
                            label="Error rate"
                            value={data.error_rate === null ? "n/a" : `${(data.error_rate * 100).toFixed(1)}%`}
                            sub={`${data.error_traces.toLocaleString()} traces with an error span`}
                        />
                        <Card label="p50 duration" value={fmtDuration(data.p50_ns)} />
                        <Card label="p95 duration" value={fmtDuration(data.p95_ns)} />
                        <Card label="p99 duration" value={fmtDuration(data.p99_ns)} />
                    </div>

                    <section className="mt-6">
                        <h2 className="mb-2 font-medium">Recent traces with errors</h2>
                        {data.recent_errors.length === 0 ? (
                            <p className="text-muted">No error traces in this range.</p>
                        ) : (
                            <div className="overflow-x-auto">
                                <table className="w-full min-w-[640px] border-collapse text-left">
                                    <thead>
                                        <tr className="border-b border-line text-muted">
                                            <th className="py-1.5 pr-3 font-normal">Start</th>
                                            <th className="py-1.5 pr-3 font-normal">First span</th>
                                            <th className="py-1.5 pr-3 font-normal">Services</th>
                                            <th className="py-1.5 pr-3 text-right font-normal">Errors</th>
                                            <th className="py-1.5 text-right font-normal">Duration</th>
                                        </tr>
                                    </thead>
                                    <tbody>
                                        {data.recent_errors.map((t) => (
                                            <tr key={t.trace_id} className="border-b border-line hover:bg-panel">
                                                <td className="whitespace-nowrap py-1.5 pr-3">
                                                    <Link to={`/traces/${t.trace_id}`} className="hover:text-accent">
                                                        {fmtTime(t.start_ns)}
                                                    </Link>
                                                </td>
                                                <td className="max-w-64 truncate py-1.5 pr-3" title={t.root_name}>
                                                    {t.root_name}
                                                </td>
                                                <td className="py-1.5 pr-3 text-muted">{t.services.join(", ")}</td>
                                                <td className="py-1.5 pr-3 text-right text-danger">{t.error_count}</td>
                                                <td className="whitespace-nowrap py-1.5 text-right">{fmtDuration(t.duration_ns)}</td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        )}
                    </section>

                    <p className="mt-6 text-xs text-muted">
                        Computed in {data.query_ms} ms (single measurement, not a benchmark). Not built yet: request volume
                        chart, per-service health (Services page). CPU and memory are not collected at all.
                    </p>
                </div>
            )}
        </div>
    );
}