// Detector v3: same as v2 (leaf errors only), plus a skip rule: a run whose culprit service has
// too few spans in the baseline or fault window is not usable, so it is skipped and not counted.
// Run from the ingest folder. ClickHouse must be running. Read-only, changes no data.
import { readFileSync } from "node:fs";

const CH_URL = process.env.CH_URL ?? "http://localhost:8123/";
const FAULTS_FILE = "..\\bench\\faults\\faults.json"; // relative to the ingest folder
const MIN_SPANS = 10; // guess, not tuned: ignore operations with too few spans in the fault window (noise)
const MIN_RUN_SPANS = 50; // NEW: guess, same threshold inject.ts warns about. Below this the run is unusable.

interface Row { service: string; name: string; errors: number; total: number }

// Leaf-error spans and total spans per (service, operation) inside one time window.
async function windowRows(fromMs: number, toMs: number): Promise<Row[]> {
    // Time filter, reused in both the outer query and the subquery. Numbers come from our own faults.json.
    const win =
        `start_time >= fromUnixTimestamp64Milli(toInt64(${fromMs})) ` +
        `AND start_time < fromUnixTimestamp64Milli(toInt64(${toMs}))`;
    // The subquery lists every span_id that is a parent of an error span. An error span whose id is
    // in that list has an error child, so it is not a leaf. This matches on span_id only (not trace_id);
    // a random 16-hex id collision is very unlikely, but I did not measure it.
    const sql =
        `SELECT service, name, ` +
        `countIf(status_code = 2 AND span_id NOT IN ` +
        `(SELECT parent_span_id FROM spans WHERE status_code = 2 AND ${win})) AS errors, ` +
        `count() AS total FROM spans WHERE ${win} GROUP BY service, name FORMAT JSONEachRow`;
    const res = await fetch(CH_URL, {
        method: "POST",
        headers: { "X-ClickHouse-User": "dev", "X-ClickHouse-Key": "dev" },
        body: sql,
    });
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${await res.text()}`);
    const text = (await res.text()).trim();
    if (text === "") return [];
    // 64-bit counts arrive as strings, so convert with Number()
    return text.split("\n").map((l) => {
        const r = JSON.parse(l);
        return { service: r.service, name: r.name, errors: Number(r.errors), total: Number(r.total) };
    });
}

const key = (r: Row) => `${r.service}\u0000${r.name}`;

// NEW: total spans of one service in a window (sum over its operations).
const serviceTotal = (rows: Row[], service: string) =>
    rows.filter((r) => r.service === service).reduce((sum, r) => sum + r.total, 0);

async function main() {
    const runs: any[] = JSON.parse(readFileSync(FAULTS_FILE, "utf8"));
    let top1 = 0, top3 = 0, used = 0, skipped = 0;

    for (const run of runs) {
        const baseRows = await windowRows(run.baseline_start_ms, run.baseline_end_ms);
        const fault = await windowRows(run.fault_start_ms, run.fault_end_ms);

        // NEW: skip rule. Compare the culprit's span counts with the threshold before ranking anything.
        const bTotal = serviceTotal(baseRows, run.culprit_service);
        const fTotal = serviceTotal(fault, run.culprit_service);
        if (bTotal < MIN_RUN_SPANS || fTotal < MIN_RUN_SPANS) {
            skipped++;
            console.log(`\n${run.flag}=${run.variant}  culprit=${run.culprit_service}  -> SKIPPED (spans: baseline ${bTotal}, fault ${fTotal}, need ${MIN_RUN_SPANS})`);
            continue;
        }
        used++;

        const base = new Map(baseRows.map((r) => [key(r), r]));

        // Score = fault leaf-error rate minus baseline leaf-error rate. Missing in baseline counts as rate 0.
        const scored = fault
            .filter((r) => r.total >= MIN_SPANS)
            .map((r) => {
                const b = base.get(key(r));
                const baseRate = b && b.total > 0 ? b.errors / b.total : 0;
                return { service: r.service, name: r.name, score: r.errors / r.total - baseRate };
            })
            .sort((a, b) => b.score - a.score);

        // Collapse to services: a service's score is its best operation (list is already sorted).
        const services: { service: string; name: string; score: number }[] = [];
        for (const s of scored) if (!services.some((x) => x.service === s.service)) services.push(s);

        const rank = services.findIndex((s) => s.service === run.culprit_service) + 1; // 0 means not found
        if (rank === 1) top1++;
        if (rank >= 1 && rank <= 3) top3++;

        console.log(`\n${run.flag}=${run.variant}  culprit=${run.culprit_service}  -> rank ${rank || "not found"}`);
        for (const s of services.slice(0, 3)) {
            console.log(`   ${s.service.padEnd(16)} ${s.name.slice(0, 40).padEnd(42)} +${(100 * s.score).toFixed(1)} pts`);
        }
    }
    // CHANGED: counts are over used runs only, skipped runs are reported separately.
    console.log(`\nused ${used} runs, skipped ${skipped}`);
    console.log(`top-1: ${top1}/${used}   top-3: ${top3}/${used}`);
    console.log("These runs are the tuning set. This is NOT the final accuracy number.");
}

main().catch((e) => { console.error(e); process.exit(1); });