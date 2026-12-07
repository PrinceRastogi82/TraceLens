import { query } from "./clickhouse";
import { toNum } from "./overview";

const MAX_EDGES = 500; // guard so a huge edge list cannot flood the page. Not measured.

// One raw row from ClickHouse. 64-bit numbers arrive as text, so each field allows string or number.
interface EdgeRaw {
    caller: string;
    callee: string;
    calls: string | number;
    errors: string | number;
}

export async function getDependencies(rangeSeconds: number) {
    const started = performance.now(); // for the "computed in N ms" number

    // Each side of the join is a subquery that selects only the columns it needs.
    // Why: ClickHouse keeps the right-hand table in RAM, so fewer columns = less memory.
    // Child side: parent_span_id != '' drops root spans (they have no parent to join to).
    // Orphan spans (parent missing from the table) simply find no match and are skipped.
    // Join memory and time on ~1.9M rows are NOT measured.
    // rangeSeconds and MAX_EDGES are numbers we control, so putting them in the text is safe.
    const sql = `
SELECT
    p.service AS caller,
    c.service AS callee,
    count() AS calls,
    countIf(c.status_code = 2) AS errors
FROM (
    SELECT trace_id, parent_span_id, service, status_code
    FROM spans
    WHERE start_time >= now() - toIntervalSecond(${rangeSeconds})
      AND parent_span_id != ''
) AS c
INNER JOIN (
    SELECT trace_id, span_id, service
    FROM spans
    WHERE start_time >= now() - toIntervalSecond(${rangeSeconds})
) AS p
ON c.trace_id = p.trace_id AND c.parent_span_id = p.span_id
WHERE p.service != c.service
GROUP BY caller, callee
ORDER BY calls DESC
LIMIT ${MAX_EDGES}`;

    const rows = await query<EdgeRaw>(sql);

    return {
        range_seconds: rangeSeconds,
        truncated: rows.length === MAX_EDGES, // tells the page if the list was cut
        edges: rows.map((r) => {
            const calls = toNum(r.calls) ?? 0;
            const errors = toNum(r.errors) ?? 0;
            return {
                caller: r.caller,
                callee: r.callee,
                calls,
                errors,
                error_rate: calls > 0 ? errors / calls : null, // share of calls whose callee span errored
            };
        }),
        query_ms: Math.round(performance.now() - started),
    };
}