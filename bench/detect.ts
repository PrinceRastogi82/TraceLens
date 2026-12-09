// Detector v4: same scoring as v3 (leaf errors only). Two filters decide which runs count:
//   1) span rule: culprit needs >= MIN_RUN_SPANS spans in both windows (as v3)
//   2) validity rule: baseline was healthy AND the fault produced extra client-visible failures
// The validity rule does not look at the detector's rank, so it cannot be tuned toward good results.
// NEW: every run's outcome is also saved to bench\detect-results.json, because spans expire after 7 days (TTL)
// and the results could not be reproduced later otherwise.
// Run from the ingest folder. ClickHouse must be running. Read-only on ClickHouse; writes only the results file.
import { readFileSync, writeFileSync } from "node:fs"; // NEW: writeFileSync to save the results file

const CH_URL = process.env.CH_URL ?? "http://localhost:8123/";
const FAULTS_FILE = "..\\bench\\faults\\faults.json"; // relative to the ingest folder
const RESULTS_FILE = "..\\bench\\detect-results.json"; // NEW: snapshot of this detector run
const MIN_SPANS = 10; // guess, not tuned: ignore operations with too few spans in the fault window (noise)
const MIN_RUN_SPANS = 50; // guess: duplicated in inject.ts, to be shared in a later step
const MAX_BASELINE_FAIL_RATE = 0.05; // guess, not tuned: baseline checkout may fail at most 5%

interface Row { service: string; name: string; errors: number; total: number }

// Leaf-error spans and total spans per (service, operation) inside one time window.
async function windowRows(fromMs: number, toMs: number): Promise<Row[]> {
    // Time filter, reused in the outer query and the subquery. Numbers come from our own faults.json.
    const win =
        `start_time >= fromUnixTimestamp64Milli(toInt64(${fromMs})) ` +
        `AND start_time < fromUnixTimestamp64Milli(toInt64(${toMs}))`;
    // The subquery lists span_ids that are parents of error spans. An error span in that list has an
    // error child, so it is not a leaf. Matches span_id only (not trace_id); collision risk not measured.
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

// Total spans of one service in a window (sum over its operations).
const serviceTotal = (rows: Row[], service: string) =>
    rows.filter((r) => r.service === service).reduce((sum, r) => sum + r.total, 0);

// Failures our own traffic script saw from outside. Missing fields count as 0
// because older runs used a different traffic mix and may not have every field.
const failures = (t: any) => (t.checkout_fail ?? 0) + (t.cart_fail ?? 0) + (t.product_fail ?? 0);

// Returns a reason string if the run is NOT valid, or null if it is valid.
// Reads only the traffic counts stored in faults.json, never the detector's rank.
function validityProblem(run: any): string | null {
    const b = run.traffic?.baseline;
    const f = run.traffic?.fault;
    // Without stored traffic counts we cannot confirm the fault triggered, so we do not count the run.
    if (!b || !f) return "no traffic counts stored in faults.json";
    // Baseline health: share of checkout attempts that failed while the flag was off.
    const attempts = (b.checkout_ok ?? 0) + (b.checkout_fail ?? 0);
    if (attempts === 0) return "no checkout attempts in baseline";
    const failRate = (b.checkout_fail ?? 0) / attempts;
    if (failRate > MAX_BASELINE_FAIL_RATE) {
        return `baseline unhealthy (checkout fail rate ${(100 * failRate).toFixed(1)}%)`;
    }
    // Trigger check: the fault window must show more failures than the baseline window.
    const bf = failures(b);
    const ff = failures(f);
    if (ff <= bf) return `fault not visible from outside (failures: baseline ${bf}, fault ${ff})`;
    return null;
}

async function main() {
    const runs: any[] = JSON.parse(readFileSync(FAULTS_FILE, "utf8"));
    let top1 = 0, top3 = 0, used = 0, skipped = 0;
    // NEW: one entry per run (used or skipped), written to RESULTS_FILE at the end.
    const results: any[] = [];

    for (const run of runs) {
        const label = `${run.flag}=${run.variant}  culprit=${run.culprit_service}`;
        const baseRows = await windowRows(run.baseline_start_ms, run.baseline_end_ms);
        const fault = await windowRows(run.fault_start_ms, run.fault_end_ms);

        // Skip rule 1 (as v3): culprit span counts in both windows.
        const bTotal = serviceTotal(baseRows, run.culprit_service);
        const fTotal = serviceTotal(fault, run.culprit_service);
        if (bTotal < MIN_RUN_SPANS || fTotal < MIN_RUN_SPANS) {
            skipped++;
            console.log(`\n${label}  -> SKIPPED (spans: baseline ${bTotal}, fault ${fTotal}, need ${MIN_RUN_SPANS})`);
            results.push({ flag: run.flag, variant: run.variant, culprit: run.culprit_service, fault_start_ms: run.fault_start_ms, status: "skipped", reason: `spans: baseline ${bTotal}, fault ${fTotal}, need ${MIN_RUN_SPANS}` });
            continue;
        }
        // Skip rule 2: validity from traffic counts.
        const problem = validityProblem(run);
        if (problem) {
            skipped++;
            console.log(`\n${label}  -> SKIPPED (${problem})`);
            results.push({ flag: run.flag, variant: run.variant, culprit: run.culprit_service, fault_start_ms: run.fault_start_ms, status: "skipped", reason: problem });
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

        // NEW: save the rank and the top 3 services so the result can be read after the spans expire.
        results.push({
            flag: run.flag, variant: run.variant, culprit: run.culprit_service, fault_start_ms: run.fault_start_ms,
            status: "used", rank: rank || null,
            top3: services.slice(0, 3).map((s) => ({ service: s.service, score: Number(s.score.toFixed(4)) })),
        });

        console.log(`\n${label}  -> rank ${rank || "not found"}`);
        for (const s of services.slice(0, 3)) {
            console.log(`   ${s.service.padEnd(16)} ${s.name.slice(0, 40).padEnd(42)} +${(100 * s.score).toFixed(1)} pts`);
        }
    }
    console.log(`\nused ${used} runs, skipped ${skipped}`);
    console.log(`top-1: ${top1}/${used}   top-3: ${top3}/${used}`);
    // Tuning and test runs are still mixed here: the split is not stored in faults.json yet.
    console.log("Tuning and test runs are mixed. This is NOT the final accuracy number.");

    // NEW: generatedAt tells later readers how old this snapshot is.
    writeFileSync(
        RESULTS_FILE,
        JSON.stringify({ generatedAt: new Date().toISOString(), used, skipped, top1, top3, results }, null, 2),
    );
    console.log("Saved: bench\\detect-results.json");
}

main().catch((e) => { console.error(e); process.exit(1); });