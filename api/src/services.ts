import { query } from "./clickhouse";
import { toNum } from "./overview";

const MAX_SERVICES = 200; // guard so a huge service list cannot flood the page. Not measured.

// One raw row from ClickHouse. 64-bit numbers arrive as text, so each field allows string or number.
interface ServiceRaw {
    service: string;
    span_count: string | number;
    trace_count: string | number;
    error_spans: string | number;
    p50: string | number | null;
    p95: string | number | null;
}

export async function getServices(rangeSeconds: number) {
    const started = performance.now(); // for the "computed in N ms" number

    // One row per service. Durations here are per SPAN (one operation), not per trace.
    // A span's duration includes the time of the calls it makes, so a caller like frontend looks slow
    // when something it calls is slow.
    // rangeSeconds and MAX_SERVICES are numbers we control, so putting them in the text is safe.
    const sql = `
SELECT
    service,
    count() AS span_count,
    uniqExact(trace_id) AS trace_count,
    countIf(status_code = 2) AS error_spans,
    quantileExact(0.5)(duration_ns) AS p50,
    quantileExact(0.95)(duration_ns) AS p95
FROM spans
WHERE start_time >= now() - toIntervalSecond(${rangeSeconds})
GROUP BY service
ORDER BY span_count DESC
LIMIT ${MAX_SERVICES}`;

    const rows = await query<ServiceRaw>(sql);

    return {
        range_seconds: rangeSeconds,
        truncated: rows.length === MAX_SERVICES, // tells the page if the list was cut
        services: rows.map((r) => {
            const spans = toNum(r.span_count) ?? 0;
            const errors = toNum(r.error_spans) ?? 0;
            return {
                service: r.service,
                span_count: spans,
                trace_count: toNum(r.trace_count) ?? 0,
                error_spans: errors,
                error_rate: spans > 0 ? errors / spans : null, // share of spans that are errors
                p50_ns: toNum(r.p50),
                p95_ns: toNum(r.p95),
            };
        }),
        query_ms: Math.round(performance.now() - started),
    };
}