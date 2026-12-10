import { useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { fetchDeployments, type DeploymentsData } from "../api";
import { StatusBadge } from "../components/StatusBadge";
import { fmtPercent } from "../format";

const RANGES: [string, string][] = [
    ["15m", "Last 15 min"],
    ["1h", "Last hour"],
    ["24h", "Last 24 hours"],
    ["7d", "Last 7 days"],
];

// Fake services from bench/deploy-gen.ts are named dg1-cart, dg12-payment and so on.
const isSynthetic = (service: string) => /^dg\d+-/.test(service);

export function Deployments() {
    const [params, setParams] = useSearchParams();
    // 24h default: the API runs one query per deploy, so a smaller range keeps it faster (not measured for 7d)
    const range = params.get("range") ?? "24h";
    const [hideSynthetic, setHideSynthetic] = useState(false); // shown by default, always labelled

    const [data, setData] = useState<DeploymentsData | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);

    useEffect(() => {
        const ctrl = new AbortController(); // cancels the request if the range changes quickly
        setLoading(true);
        setError(null);
        fetchDeployments(range, ctrl.signal)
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

    const all = data?.deploys ?? [];
    const shown = hideSynthetic ? all.filter((d) => !isSynthetic(d.service)) : all;
    const hiddenCount = all.length - shown.length;
    const flaggedCount = shown.filter((d) => d.above_threshold).length;
    const alarmPoints = data ? Math.round(100 * data.thresholds.alarm) : 5;

    return (
        <div>
            <div className="mb-4 flex flex-wrap items-center gap-3">
                <h1 className="text-lg font-semibold">Deployments</h1>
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
                    <input type="checkbox" checked={hideSynthetic} onChange={(e) => setHideSynthetic(e.target.checked)} />
                    <span>Hide dg-* (synthetic deploy test data)</span>
                </label>
            </div>

            <p className="mb-4 max-w-3xl rounded border border-line p-3 text-muted">
                A deploy here means: a service started sending a new service.version. Empty versions are ignored. The change is
                the leaf-error rate of that service after the deploy minus before (equal windows on both sides). A row is
                flagged when the rate rose by at least {alarmPoints} points. This is not a root-cause verdict. The real demo
                sends 3.1.0 from every service, so it has no deploys; every row below that is tagged synthetic comes from
                bench/deploy-gen.ts. The 5-point threshold and the 50-span minimum are untuned guesses.
            </p>

            {error && (
                <div className="mb-4 rounded border border-danger/60 p-3">
                    <p className="error">{error}</p>
                    <p className="mt-1 text-muted">Check that the API (port 4320) and ClickHouse are running.</p>
                </div>
            )}

            {loading && !data && (
                <div className="animate-pulse space-y-2" aria-label="Loading deployments">
                    {[0, 1, 2, 3, 4].map((i) => (
                        <div key={i} className="h-7 rounded bg-panel" />
                    ))}
                </div>
            )}

            {data && all.length === 0 && (
                <p className="text-muted">
                    No deploys found in this range. That is expected for the real demo data. For the synthetic test data, try
                    a wider range (it expires after 7 days).
                </p>
            )}

            {data && all.length > 0 && shown.length === 0 && (
                <p className="text-muted">Only synthetic dg-* deploys exist in this range. Untick the box above to see them.</p>
            )}

            {data && shown.length > 0 && (
                <div className={`overflow-x-auto ${loading ? "opacity-60" : ""}`}>
                    <table className="w-full min-w-[820px] border-collapse text-left">
                        <thead>
                            <tr className="border-b border-line text-muted">
                                <th className="py-1.5 pr-3 font-normal">Service</th>
                                {/* CHANGED: Flag moved next to Service so it stays visible without horizontal scrolling */}
                                <th className="py-1.5 pr-3 font-normal">Flag</th>
                                <th className="py-1.5 pr-3 font-normal">Version</th>
                                <th className="py-1.5 pr-3 font-normal">First seen</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Error % before</th>
                                <th className="py-1.5 pr-3 text-right font-normal">Error % after</th>
                                <th className="py-1.5 text-right font-normal">Change</th>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.map((d) => {
                                // Rates here are leaf errors / spans on each side. The API sends counts, so divide here.
                                const before = d.before.total > 0 ? d.before.errors / d.before.total : null;
                                const after = d.after.total > 0 ? d.after.errors / d.after.total : null;
                                return (
                                    // service + version + time is unique: a version is first seen once per service
                                    <tr key={`${d.service}|${d.to_version}|${d.at_ms}`} className="border-b border-line hover:bg-panel">
                                        <td className="py-1.5 pr-3">
                                            <Link
                                                to={`/traces?range=${range}&service=${encodeURIComponent(d.service)}`}
                                                className="hover:text-accent"
                                            >
                                                {d.service}
                                            </Link>
                                            {isSynthetic(d.service) && <span className="ml-2 text-xs text-muted">synthetic</span>}
                                        </td>
                                        <td className={`py-1.5 pr-3 ${d.above_threshold ? "text-danger" : "text-muted"}`}>
                                            {d.above_threshold ? "flagged" : "-"}
                                        </td>
                                        <td className="whitespace-nowrap py-1.5 pr-3">
                                            {d.from_version} → {d.to_version}
                                        </td>
                                        <td className="whitespace-nowrap py-1.5 pr-3">{new Date(d.at_ms).toLocaleString()}</td>
                                        <td className="py-1.5 pr-3 text-right">{fmtPercent(before)}</td>
                                        <td className="py-1.5 pr-3 text-right">{fmtPercent(after)}</td>
                                        <td className="whitespace-nowrap py-1.5 text-right">
                                            {d.score === null
                                                ? "n/a (too few spans)"
                                                : `${d.score >= 0 ? "+" : ""}${(100 * d.score).toFixed(1)} pts`}
                                        </td>
                                    </tr>
                                );
                            })}
                        </tbody>
                    </table>
                </div>
            )}

            {data && (
                <p className="mt-4 text-xs text-muted">
                    {shown.length} deploy(s), {flaggedCount} flagged. {hiddenCount > 0 && `${hiddenCount} synthetic deploy(s) hidden. `}
                    {data.truncated && "More deploys existed than the API scores, so only the newest are listed. "}
                    Computed in {data.query_ms} ms (single measurement, not a benchmark).
                </p>
            )}
        </div>
    );
}