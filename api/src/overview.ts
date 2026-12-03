import { query } from "./clickhouse";
import { buildSearchSql, type TraceSummaryRaw } from "./search";

// One row from the summary query. ClickHouse sends 64-bit numbers as text,
// and a percentile of zero traces as null, so every field allows more than one type.
interface SummaryRaw {
    traces: string | number;
    error_traces: string | number;
    p50: string | number | null;
    p95: string | number | null;
    p99: string | number | null;
}

// Turns text, number or null into a safe number (or null). Stops "NaN" reaching the screen.
// Exported because services.ts needs the same conversion.
export function toNum(v: string | number | null | undefined): number | null {
    if (v === null || v === undefined) return null;
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
}

// Converts one raw trace row into the shape the browser expects.
// Used by both /api/traces and /api/overview so the conversion exists only once.
export function toSummary(r: TraceSummaryRaw) {
    return {
        trace_id: r.trace_id,
        start_ns: r.start_ns, // kept as text: unix nanoseconds are too big for a JS number
        duration_ns: Number(r.dur_ns),
        span_count: Number(r.span_count),
        error_count: Number(r.error_count),
        services: [...r.services].sort(), // sorted so the order does not change between requests
        root_name: r.root_name,
    };
}

export async function getOverview(rangeSeconds: number) {
    const started = performance.now(); // for the "computed in N ms" number

    // Inner query: one row per trace (its duration and whether it had an error span).
    // Outer query: counts and percentiles over those traces.
    // rangeSeconds is a number from a fixed list in search.ts, so putting it in the text is safe.
    // quantileExact gives exact percentiles but keeps all values in memory: fine at laptop scale.
    const summarySql = `
SELECT
    count() AS traces,
    countIf(error_count > 0) AS error_traces,
    quantileExact(0.5)(dur_ns) AS p50,
    quantileExact(0.95)(dur_ns) AS p95,
    quantileExact(0.99)(dur_ns) AS p99
FROM (
    SELECT
        trace_id,
        max(toUnixTimestamp64Nano(start_time) + toInt64(duration_ns)) - min(toUnixTimestamp64Nano(start_time)) AS dur_ns,
        countIf(status_code = 2) AS error_count
    FROM spans
    WHERE start_time >= now() - toIntervalSecond(${rangeSeconds})
    GROUP BY trace_id
)`;

    // Latest 5 traces that have an error. Reuses the search query, so no second copy of that SQL.
    const recent = buildSearchSql({
        rangeSeconds,
        service: null,
        errorOnly: true,
        minDurationNs: 0,
        limit: 5,
        offset: 0,
    });

    // Both queries are independent, so run them together instead of one after the other.
    const [summaryRows, recentRows] = await Promise.all([
        query<SummaryRaw>(summarySql),
        query<TraceSummaryRaw>(recent.sql, recent.params),
    ]);

    const s = summaryRows[0]; // an aggregate query always returns one row
    const traces = toNum(s?.traces) ?? 0;
    const errorTraces = toNum(s?.error_traces) ?? 0;

    return {
        range_seconds: rangeSeconds,
        traces,
        error_traces: errorTraces,
        error_rate: traces > 0 ? errorTraces / traces : null, // null, not 0, when there is no data
        p50_ns: toNum(s?.p50),
        p95_ns: toNum(s?.p95),
        p99_ns: toNum(s?.p99),
        recent_errors: recentRows.slice(0, 5).map(toSummary), // search asked for limit + 1 rows, drop the extra
        query_ms: Math.round(performance.now() - started),
    };
}