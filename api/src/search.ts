// Query-string parsing and SQL for GET /api/traces. No I/O here, so it is easy to test.

const RANGE_SECONDS = new Map<string, number>([
    ["15m", 900],
    ["1h", 3600],
    ["24h", 86_400],
    ["7d", 604_800], // equals the 7-day TTL, so older data does not exist anyway
]);

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 100; // guess, not measured
const MAX_OFFSET = 100_000;
const MAX_MIN_MS = 86_400_000;

export interface SearchParams {
    rangeSeconds: number;
    service: string | null;
    errorOnly: boolean;
    minDurationNs: number;
    limit: number;
    offset: number;
}

export type ParseResult = { ok: true; value: SearchParams } | { ok: false; error: string };

export interface TraceSummaryRaw {
    trace_id: string;
    start_ns: string; // exact unix nanoseconds as text (too big for a JS number)
    dur_ns: string | number; // ClickHouse may send 64-bit numbers as text, so accept both
    span_count: string | number;
    error_count: string | number;
    services: string[];
    root_name: string;
}

// Digits only, no sign, no decimals. Returns null when invalid.
function readInt(raw: string | null, fallback: number, max: number): number | null {
    if (raw === null || raw === "") return fallback;
    if (!/^\d+$/.test(raw)) return null;
    const n = Number(raw);
    return n <= max ? n : null;
}

export function parseSearch(url: URL): ParseResult {
    const q = url.searchParams;

    const rangeSeconds = RANGE_SECONDS.get(q.get("range") ?? "24h");
    if (rangeSeconds === undefined) return { ok: false, error: "range must be 15m, 1h, 24h or 7d" };

    const service = (q.get("service") ?? "").trim();
    if (service.length > 128) return { ok: false, error: "service is too long" };

    const minMs = readInt(q.get("min_ms"), 0, MAX_MIN_MS);
    if (minMs === null) return { ok: false, error: "min_ms must be a whole number of milliseconds" };

    const limit = readInt(q.get("limit"), DEFAULT_LIMIT, MAX_LIMIT);
    if (limit === null || limit < 1) return { ok: false, error: `limit must be 1 to ${MAX_LIMIT}` };

    const offset = readInt(q.get("offset"), 0, MAX_OFFSET);
    if (offset === null) return { ok: false, error: "offset must be a whole number" };

    return {
        ok: true,
        value: {
            rangeSeconds,
            service: service === "" ? null : service,
            errorOnly: q.get("error") === "1",
            minDurationNs: minMs * 1_000_000, // max 8.64e13, safe as a JS number
            limit,
            offset,
        },
    };
}

export function buildSearchSql(p: SearchParams): { sql: string; params: Record<string, string> } {
    const having: string[] = [];
    const params: Record<string, string> = {};

    if (p.service !== null) {
        having.push("countIf(service = {service:String}) > 0");
        params.service = p.service; // the only free text, so it goes as a typed parameter
    }
    if (p.errorOnly) having.push("error_count > 0");
    if (p.minDurationNs > 0) having.push(`dur_ns >= ${p.minDurationNs}`); // validated integer

    // Numbers below are validated integers or come from a fixed list, never raw user text.
    const sql = `
SELECT
    trace_id,
    min(toUnixTimestamp64Nano(start_time)) AS first_ns,
    toString(first_ns) AS start_ns,
    max(toUnixTimestamp64Nano(start_time) + toInt64(duration_ns)) - first_ns AS dur_ns,
    count() AS span_count,
    countIf(status_code = 2) AS error_count,
    groupUniqArray(service) AS services,
    argMin(name, start_time) AS root_name
FROM spans
WHERE start_time >= now() - toIntervalSecond(${p.rangeSeconds})
GROUP BY trace_id
${having.length > 0 ? "HAVING " + having.join(" AND ") : ""}
ORDER BY first_ns DESC, trace_id DESC
LIMIT ${p.limit + 1} OFFSET ${p.offset}`;

    return { sql, params };
}