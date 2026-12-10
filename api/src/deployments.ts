import { query } from "./clickhouse";
import { toNum } from "./overview";

// Both numbers are copies of deploy-detect.ts (bench/), because api/ is a separate package. Both are untuned guesses.
const ALARM_THRESHOLD = 0.05; // a deploy is flagged if its error rate rose by at least 5 points
const MIN_WINDOW_SPANS = 50; // a deploy needs this many spans of its service on each side to get a score
const MAX_EVENTS = 40; // guess, not measured: each deploy costs one ClickHouse query, so we cap the count

interface VersionRaw { service: string; version: string; first_ms: string | number; now_ms: string | number }
interface WindowRaw { b_err: string | number; b_total: string | number; a_err: string | number; a_total: string | number }

// Milliseconds as a ClickHouse time. The numbers come from our own code, so putting them in the text is safe.
const t = (ms: number) => `fromUnixTimestamp64Milli(toInt64(${Math.round(ms)}))`;

export async function getDeployments(rangeSeconds: number) {
    const started = performance.now();

    // First time each (service, version) was seen in the range. now_ms comes from ClickHouse, not from this
    // process, so a drifting WSL clock cannot shift the windows. Empty versions are skipped: they are old rows
    // from before the column existed, not a real version.
    const versionRows = await query<VersionRaw>(`
SELECT service, service_version AS version,
       toUnixTimestamp64Milli(min(start_time)) AS first_ms,
       toUnixTimestamp64Milli(now64(3)) AS now_ms
FROM spans
WHERE start_time >= now() - toIntervalSecond(${rangeSeconds}) AND service_version != ''
GROUP BY service, service_version`);

    const nowMs = versionRows.length > 0 ? toNum(versionRows[0].now_ms) ?? 0 : 0;
    const rangeStartMs = nowMs - rangeSeconds * 1000;

    // A service with 2+ versions has deploys: each version that first appears after the previous one.
    const byService = new Map<string, { version: string; first_ms: number }[]>();
    for (const r of versionRows) {
        if (!byService.has(r.service)) byService.set(r.service, []);
        byService.get(r.service)!.push({ version: r.version, first_ms: toNum(r.first_ms) ?? 0 });
    }
    const events: { service: string; from_version: string; to_version: string; at_ms: number }[] = [];
    for (const [service, versions] of byService) {
        versions.sort((a, b) => a.first_ms - b.first_ms);
        for (let i = 1; i < versions.length; i++) {
            events.push({ service, from_version: versions[i - 1].version, to_version: versions[i].version, at_ms: versions[i].first_ms });
        }
    }
    events.sort((a, b) => b.at_ms - a.at_ms); // newest first, so the cap drops the oldest deploys
    const truncated = events.length > MAX_EVENTS;

    const deploys = [];
    for (const e of events.slice(0, MAX_EVENTS)) {
        // Equal-length windows on both sides of the deploy, limited by the range start and by "now".
        const w = Math.min(e.at_ms - rangeStartMs, nowMs - e.at_ms);
        if (w <= 0) continue;
        const from = e.at_ms - w;
        const to = e.at_ms + w;

        // Leaf rule (same idea as detect.ts): an error span whose span_id is the parent of another error span
        // is not counted. The inner query lists those parents across ALL services in the window.
        // The leaf flag is computed once in the inner select, then split into before/after with countIf.
        const sql = `
SELECT
    countIf(leaf AND start_time < ${t(e.at_ms)}) AS b_err,
    countIf(start_time < ${t(e.at_ms)}) AS b_total,
    countIf(leaf AND start_time >= ${t(e.at_ms)}) AS a_err,
    countIf(start_time >= ${t(e.at_ms)}) AS a_total
FROM (
    SELECT start_time,
           (status_code = 2 AND span_id NOT IN (
               SELECT parent_span_id FROM spans
               WHERE status_code = 2 AND start_time >= ${t(from)} AND start_time < ${t(to)}
           )) AS leaf
    FROM spans
    WHERE service = {svc:String} AND start_time >= ${t(from)} AND start_time < ${t(to)}
)`;
        const row = (await query<WindowRaw>(sql, { svc: e.service }))[0];
        const before = { errors: toNum(row?.b_err) ?? 0, total: toNum(row?.b_total) ?? 0 };
        const after = { errors: toNum(row?.a_err) ?? 0, total: toNum(row?.a_total) ?? 0 };
        const scorable = before.total >= MIN_WINDOW_SPANS && after.total >= MIN_WINDOW_SPANS;
        const score = scorable ? after.errors / after.total - before.errors / before.total : null; // null = too little data
        deploys.push({ ...e, window_ms: w, before, after, score, above_threshold: score !== null && score >= ALARM_THRESHOLD });
    }
    // Best score first, unscorable deploys last.
    deploys.sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity));

    return {
        range_seconds: rangeSeconds,
        truncated, // true if there were more than MAX_EVENTS deploys
        thresholds: { alarm: ALARM_THRESHOLD, min_window_spans: MIN_WINDOW_SPANS },
        deploys,
        query_ms: Math.round(performance.now() - started),
    };
}