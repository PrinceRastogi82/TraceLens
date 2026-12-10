// Detector v5.1: same scoring as v5. Changes: ad_fail counts as a client-visible failure, and a baseline
// ad health check was added (it only applies to runs that recorded ad counts).
// Run from the ingest folder. ClickHouse must be running. Read-only on ClickHouse; writes only the results file.
import { readFileSync, writeFileSync } from "node:fs";
import { MIN_RUN_SPANS } from "./constants"; // shared with inject.ts

const CH_URL = process.env.CH_URL ?? "http://localhost:8123/";
const FAULTS_FILE = "..\\bench\\faults\\faults.json"; // relative to the ingest folder
const RESULTS_FILE = "..\\bench\\detect-results.json";
const MIN_SPANS = 10; // guess, not tuned: ignore operations with too few spans in the fault window (noise)
const MAX_BASELINE_FAIL_RATE = 0.05; // guess, not tuned: baseline checkout (and ad) may fail at most 5%

// Split for the runs recorded BEFORE inject.ts stored a split field. Written down in code (not hidden)
// and matches decisions.md: tune = payment 100%/25%, cart 50%/100%; test = payment 50%.
// Runs not listed here and without a stored split are reported as "unassigned".
const LEGACY_SPLIT: Record<string, "tune" | "test"> = {
    "paymentFailure=100%": "tune",
    "paymentFailure=25%": "tune",
    "cartFailure=50%": "tune",
    "cartFailure=100%": "tune",
    "paymentFailure=50%": "test",
};
const splitOf = (run: any): string => run.split ?? LEGACY_SPLIT[`${run.flag}=${run.variant}`] ?? "unassigned";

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
// NEW: ad_fail is included, so an adFailure run can show up as "visible from outside".
const failures = (t: any) => (t.checkout_fail ?? 0) + (t.cart_fail ?? 0) + (t.product_fail ?? 0) + (t.ad_fail ?? 0);

// Returns a reason string if the run is NOT valid, or null if it is valid.
// Reads only the traffic counts stored in faults.json, never the detector's rank.
function validityProblem(run: any): string | null {
    const b = run.traffic?.baseline;
    const f = run.traffic?.fault;
    if (!b || !f) return "no traffic counts stored in faults.json";
    const attempts = (b.checkout_ok ?? 0) + (b.checkout_fail ?? 0);
    if (attempts === 0) return "no checkout attempts in baseline";
    const failRate = (b.checkout_fail ?? 0) / attempts;
    if (failRate > MAX_BASELINE_FAIL_RATE) {
        return `baseline unhealthy (checkout fail rate ${(100 * failRate).toFixed(1)}%)`;
    }
    // NEW: baseline ad health. Skipped when the run recorded no ad requests (older runs), so they are unaffected.
    const adAttempts = (b.ad_ok ?? 0) + (b.ad_fail ?? 0);
    if (adAttempts > 0) {
        const adFailRate = (b.ad_fail ?? 0) / adAttempts;
        if (adFailRate > MAX_BASELINE_FAIL_RATE) {
            return `baseline unhealthy (ad fail rate ${(100 * adFailRate).toFixed(1)}%)`;
        }
    }
    const bf = failures(b);
    const ff = failures(f);
    if (ff <= bf) return `fault not visible from outside (failures: baseline ${bf}, fault ${ff})`;
    return null;
}

async function main() {
    const runs: any[] = JSON.parse(readFileSync(FAULTS_FILE, "utf8"));
    let skipped = 0;
    // Counters per split instead of one mixed total.
    const stats: Record<string, { used: number; top1: number; top3: number }> = {
        tune: { used: 0, top1: 0, top3: 0 },
        test: { used: 0, top1: 0, top3: 0 },
        unassigned: { used: 0, top1: 0, top3: 0 },
    };
    const results: any[] = [];

    for (const run of runs) {
        const split = splitOf(run);
        const label = `${run.flag}=${run.variant}  culprit=${run.culprit_service}  [${split}]`;
        const baseRows = await windowRows(run.baseline_start_ms, run.baseline_end_ms);
        const fault = await windowRows(run.fault_start_ms, run.fault_end_ms);
        const common = { flag: run.flag, variant: run.variant, culprit: run.culprit_service, split, fault_start_ms: run.fault_start_ms };

        // Skip rule 1: culprit span counts in both windows.
        const bTotal = serviceTotal(baseRows, run.culprit_service);
        const fTotal = serviceTotal(fault, run.culprit_service);
        if (bTotal < MIN_RUN_SPANS || fTotal < MIN_RUN_SPANS) {
            skipped++;
            const reason = `spans: baseline ${bTotal}, fault ${fTotal}, need ${MIN_RUN_SPANS}`;
            console.log(`\n${label}  -> SKIPPED (${reason})`);
            results.push({ ...common, status: "skipped", reason });
            continue;
        }
        // Skip rule 2: validity from traffic counts.
        const problem = validityProblem(run);
        if (problem) {
            skipped++;
            console.log(`\n${label}  -> SKIPPED (${problem})`);
            results.push({ ...common, status: "skipped", reason: problem });
            continue;
        }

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
        const st = stats[split] ?? stats.unassigned; // any unexpected split value goes to "unassigned"
        st.used++;
        if (rank === 1) st.top1++;
        if (rank >= 1 && rank <= 3) st.top3++;

        results.push({
            ...common, status: "used", rank: rank || null,
            top3: services.slice(0, 3).map((s) => ({ service: s.service, score: Number(s.score.toFixed(4)) })),
        });

        console.log(`\n${label}  -> rank ${rank || "not found"}`);
        for (const s of services.slice(0, 3)) {
            console.log(`   ${s.service.padEnd(16)} ${s.name.slice(0, 40).padEnd(42)} +${(100 * s.score).toFixed(1)} pts`);
        }
    }

    console.log(`\nskipped ${skipped} runs (not counted anywhere)`);
    for (const name of ["tune", "test", "unassigned"]) {
        const s = stats[name];
        console.log(`${name.padEnd(10)} used ${s.used}  top-1 ${s.top1}/${s.used}  top-3 ${s.top3}/${s.used}`);
    }
    console.log("Few runs and only a few culprit services: NOT a final accuracy number.");

    writeFileSync(
        RESULTS_FILE,
        JSON.stringify({ generatedAt: new Date().toISOString(), skipped, stats, results }, null, 2),
    );
    console.log("Saved: bench\\detect-results.json");
}

main().catch((e) => { console.error(e); process.exit(1); });