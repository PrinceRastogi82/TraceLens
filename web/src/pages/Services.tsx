import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchDependencies, fetchServices, type DependenciesData, type ServicesData } from "../api";
import { StatusBadge } from "../components/StatusBadge";
import { fmtDuration, fmtPercent } from "../format";

const RANGES: [string, string][] = [
    ["15m", "Last 15 min"],
    ["1h", "Last hour"],
    ["24h", "Last 24 hours"],
    ["7d", "Last 7 days"],
];

// Our own benchmark script names its fake services bench-cart, bench-frontend and so on.
const BENCH_PREFIX = "bench-";

export function Services() {
    const [params, setParams] = useSearchParams();
    const range = params.get("range") ?? "7d"; // 7d default: the demo data is days old, 24h would show nothing
    const [hideBench, setHideBench] = useState(true); // synthetic services hidden unless the person asks

    const [data, setData] = useState<ServicesData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    // NEW: dependency edges have their own state, so a failure here does not hide the services table.
    const [deps, setDeps] = useState<DependenciesData | null>(null);
    const [depsError, setDepsError] = useState<string | null>(null);

    useEffect(() => {
        const ctrl = new AbortController(); // cancels the request if the range changes quickly
        setLoading(true);
        setError(null);
        fetchServices(range, ctrl.signal)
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

    // NEW: second request for the call edges, same range, same cancel pattern.
    useEffect(() => {
        const ctrl = new AbortController();
        setDepsError(null);
        fetchDependencies(range, ctrl.signal)
            .then((d) => {
                if (!ctrl.signal.aborted) setDeps(d);
            })
            .catch((e) => {
                if (ctrl.signal.aborted) return;
                setDeps(null);
                setDepsError(e instanceof Error ? e.message : "unknown error");
            });
        return () => ctrl.abort();
    }, [range]);

    const all = data?.services ?? [];
    const shown = hideBench ? all.filter((s) => !s.service.startsWith(BENCH_PREFIX)) : all;
    const hiddenCount = all.length - shown.length;

    // NEW: an edge counts as synthetic if either end is a bench-* service.
    const allEdges = deps?.edges ?? [];
    const shownEdges = hideBench
        ? allEdges.filter((e) => !e.caller.startsWith(BENCH_PREFIX) && !e.callee.startsWith(BENCH_PREFIX))
        : allEdges;
    const hiddenEdges = allEdges.length - shownEdges.length;

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-center gap-3">
                <h1 className="text-lg font-semibold">Services</h1>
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
                <label className="flex items-center gap-2">
                    <input type="checkbox" checked={hideBench} onChange={(e) => setHideBench(e.target.checked)} />
                    <span>Hide bench-* (synthetic benchmark)</span>
                </label>
            </div>

            <p className="mb-4 max-w-3xl rounded border border-line p-3 text-muted">
                Durations are per span (one operation), not per trace. A span includes the time of the calls it makes, so a
                caller such as frontend looks slow when something it calls is slow. Error % is the share of spans with an
                error status. The call table below is built from parent-child spans in different services; there is no graph
                yet, and calls whose parent span is missing are not counted.
            </p>

            {error && (
                <div className="mb-4 rounded border border-danger/60 p-3">
                    <p className="error">{error}</p>
                    <p className="mt-1 text-muted">Check that the API (port 4320) and ClickHouse are running.</p>
                </div>
            )}

            {loading && !data && (
                <div className="animate-pulse space-y-2" aria-label="Loading services">
                    {[0, 1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-7 rounded bg-panel" />
                    ))}
                </div>
            )}

            {data && all.length === 0 && (
                <p className="text-muted">No spans in this time range. Try a wider range (data older than 7 days is deleted).</p>
            )}

            {data && all.length > 0 && shown.length === 0 && (
                <p className="text-muted">Only bench-* services exist in this range. Untick the box above to see them.</p>
            )}

            {data && shown.length > 0 && (
                <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
                    <table className="w-full min-w-[720px] border-collapse text-left">
                        <thead>
                            <tr className="border-b border-line text-muted">
                                <th className="py-1.5 pr-3 font-normal">Service</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Spans</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Traces</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Error spans</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Error %</th>
                                <th className="py-1.5 pr-3 text-right font-normal">p50 span</th>
                                <th className="py-1.5 text-right font-normal">p95 span</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((s) => (
                                <tr key={s.service} className="border-b border-line hover:bg-panel">
                                    <td className="py-1.5 pr-3">
                                        {/* Opens the Trace Explorer already filtered to this service */}
                                        <Link
                                            to={`/traces?range=${range}&service=${encodeURIComponent(s.service)}`}
                                            className="hover:text-accent"
                                        >
                                            {s.service}
                                        </Link>
                                    </td>
                                    <td className="py-1.5 pr-3 text-right">{s.span_count.toLocaleString()}</td>
                                    <td className="py-1.5 pr-3 text-right">{s.trace_count.toLocaleString()}</td>
                                    <td className={`py-1.5 pr-3 text-right ${s.error_spans > 0 ? "text-danger" : "text-muted"}`}>
                                        {s.error_spans.toLocaleString()}
                                    </td>
                                    <td className="py-1.5 pr-3 text-right">{fmtPercent(s.error_rate)}</td>
                                    <td className="whitespace-nowrap py-1.5 pr-3 text-right">{fmtDuration(s.p50_ns)}</td>
                                    <td className="whitespace-nowrap py-1.5 text-right">{fmtDuration(s.p95_ns)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {data && (
                <p className="mt-4 text-xs text-muted">
                    {hiddenCount > 0 && `${hiddenCount} bench-* service(s) hidden. `}
                    {data.truncated && "List was cut at 200 services. "}
                    Computed in {data.query_ms} ms (single measurement, not a benchmark).
                </p>
            )}

            {/* NEW: calls between services (caller -> callee) */}
            <h2 className="mb-2 mt-8 text-base font-semibold">Calls between services</h2>

            {depsError && (
                <div className="mb-4 rounded border border-danger/60 p-3">
                    <p className="error">{depsError}</p>
                </div>
            )}

            {deps && allEdges.length === 0 && <p className="text-muted">No calls between different services in this range.</p>}

            {deps && allEdges.length > 0 && shownEdges.length === 0 && (
                <p className="text-muted">Only bench-* calls exist in this range. Untick the box above to see them.</p>
            )}

            {deps && shownEdges.length > 0 && (
                <div className="overflow-x-auto">
                    <table className="w-full min-w-[520px] border-collapse text-left">
                        <thead>
                            <tr className="border-b border-line text-muted">
                                <th className="py-1.5 pr-3 font-normal">Caller</th>
                                <th className="py-1.5 pr-3 font-normal">Callee</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Calls</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Errors</th>
                                <th className="py-1.5 text-right font-normal">Error %</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shownEdges.map((e) => (
                                // caller + callee is unique per row (the API groups by this pair)
                                <tr key={`${e.caller}>${e.callee}`} className="border-b border-line hover:bg-panel">
                                    <td className="py-1.5 pr-3">{e.caller}</td>
                                    <td className="py-1.5 pr-3">{e.callee}</td>
                                    <td className="py-1.5 pr-3 text-right">{e.calls.toLocaleString()}</td>
                                    <td className={`py-1.5 pr-3 text-right ${e.errors > 0 ? "text-danger" : "text-muted"}`}>
                                        {e.errors.toLocaleString()}
                                    </td>
                                    <td className="py-1.5 text-right">{fmtPercent(e.error_rate)}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}

            {deps && (
                <p className="mt-4 text-xs text-muted">
                    {hiddenEdges > 0 && `${hiddenEdges} bench-* call(s) hidden. `}
                    {deps.truncated && "List was cut at 500 edges. "}
                    Computed in {deps.query_ms} ms (single measurement, not a benchmark).
                </p>
            )}
        </div>
    );
}