// Deploy-aware detector v1. Finds "deploys" in the DATA (a service starts sending a new service.version)
// and blames the deploy after which that service's error rate rose the most.
// It takes only the time window and the service list from deploy-truth.json. The culprit and the deploy time
// are read from the file only AFTER the prediction, to score it.
// Data is SYNTHETIC (bench/deploy-gen.ts). Run from the ingest folder. Read-only on ClickHouse.
//   npx tsx ..\bench\deploy-detect.ts              tune seeds only (the default)
//   npx tsx ..\bench\deploy-detect.ts --all-errors tune seeds, counting every error (ablation, no leaf rule)
//   npx tsx ..\bench\deploy-detect.ts --test       test seeds: run ONCE, only after the detector is frozen
import { readFileSync, writeFileSync } from "node:fs";

const CH_URL = process.env.CH_URL ?? "http://localhost:8123/";
const TRUTH_FILE = "..\\bench\\deploy-truth.json"; // relative to the ingest folder
const ALARM_THRESHOLD = 0.05; // guess, not tuned: blame a deploy only if its error rate rose by at least 5 points
const MIN_WINDOW_SPANS = 50; // guess, not tuned: a service needs this many spans before and after a deploy to be scored

const RUN_TEST = process.argv.includes("--test");
const ALL_ERRORS = process.argv.includes("--all-errors");
const SPLIT = RUN_TEST ? "test" : "tune";
const RESULTS_FILE = `..\\bench\\deploy-results-${SPLIT}${ALL_ERRORS ? "-all-errors" : ""}.json`;

// Runs one query and returns the rows. 64-bit numbers arrive as strings, so callers convert with Number().
async function ch(sql: string): Promise<any[]> {
    const res = await fetch(CH_URL, {
        method: "POST",
        headers: { "X-ClickHouse-User": "dev", "X-ClickHouse-Key": "dev" },
        body: sql + " FORMAT JSONEachRow",
    });
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${await res.text()}`);
    const text = (await res.text()).trim();
    return text === "" ? [] : text.split("\n").map((l) => JSON.parse(l));
}

// Time filter on start_time for [fromMs, toMs). The numbers come from our own truth file.
const win = (fromMs: number, toMs: number) =>
    `start_time >= fromUnixTimestamp64Milli(toInt64(${fromMs})) AND start_time < fromUnixTimestamp64Milli(toInt64(${toMs}))`;

interface Counts { errors: number; total: number }

// Error spans and total spans per service inside one window.
// Leaf rule: an error span whose span_id is the parent of another error span is not counted
// (same idea as detect.ts, matching on span_id only).
async function rates(list: string, fromMs: number, toMs: number): Promise<Map<string, Counts>> {
    const w = win(fromMs, toMs);
    const errors = ALL_ERRORS
        ? `countIf(status_code = 2)`
        : `countIf(status_code = 2 AND span_id NOT IN (SELECT parent_span_id FROM spans WHERE status_code = 2 AND service IN (${list}) AND ${w}))`;
    const rows = await ch(`SELECT service, ${errors} AS errors, count() AS total FROM spans WHERE service IN (${list}) AND ${w} GROUP BY service`);
    return new Map(rows.map((r) => [r.service, { errors: Number(r.errors), total: Number(r.total) }]));
}

interface Event { service: string; version: string; from_version: string; at_ms: number; score: number }

// All scored deploy events of one run, best score first.
async function findDeploys(services: string[], startMs: number, endMs: number): Promise<Event[]> {
    const list = services.map((s) => `'${s}'`).join(",");
    // First time each (service, version) was seen. A version that first appears later than the first one is a deploy.
    const vrows = await ch(
        `SELECT service, service_version AS version, toUnixTimestamp64Milli(min(start_time)) AS first_ms ` +
            `FROM spans WHERE service IN (${list}) AND ${win(startMs, endMs)} GROUP BY service, service_version`,
    );
    const byService = new Map<string, { version: string; first_ms: number }[]>();
    for (const r of vrows) {
        if (!byService.has(r.service)) byService.set(r.service, []);
        byService.get(r.service)!.push({ version: r.version, first_ms: Number(r.first_ms) });
    }

    const events: Event[] = [];
    for (const [service, versions] of byService) {
        versions.sort((a, b) => a.first_ms - b.first_ms);
        for (let i = 1; i < versions.length; i++) {
            const at = versions[i].first_ms;
            const before = (await rates(list, startMs, at)).get(service);
            const after = (await rates(list, at, endMs)).get(service);
            if (!before || !after || before.total < MIN_WINDOW_SPANS || after.total < MIN_WINDOW_SPANS) continue; // too little data to score
            events.push({
                service, version: versions[i].version, from_version: versions[i - 1].version, at_ms: at,
                score: after.errors / after.total - before.errors / before.total,
            });
        }
    }
    return events.sort((a, b) => b.score - a.score);
}

async function main() {
    const all: any[] = JSON.parse(readFileSync(TRUTH_FILE, "utf8"));
    const seeds = all.filter((r) => r.split === SPLIT);
    if (RUN_TEST) console.log("*** TEST seeds: run this ONCE, after the detector is frozen. Do not change detect code after looking. ***");
    const outcomes: Record<string, number> = {};
    let badTotal = 0, badCorrect = 0, noneTotal = 0, falseAlarms = 0;
    const results: any[] = [];

    for (const t of seeds) {
        const events = await findDeploys(t.services, t.window.start_ms, t.window.end_ms);
        const top = events[0];
        const predicted = top && top.score >= ALARM_THRESHOLD ? top : null;

        // Scoring: the answer is used only from here on.
        let outcome: string;
        if (!t.culprit) {
            noneTotal++;
            outcome = predicted ? "false_alarm" : "correct_none";
            if (predicted) falseAlarms++;
        } else {
            badTotal++;
            const hit = predicted && predicted.service === t.culprit.service && predicted.version === t.culprit.to_version;
            outcome = hit ? "correct" : !predicted ? "missed" : predicted.service === t.good_deploy.service ? "blamed_good_deploy" : "blamed_other";
            if (hit) badCorrect++;
        }
        outcomes[outcome] = (outcomes[outcome] ?? 0) + 1;
        const rank = t.culprit ? events.findIndex((e) => e.service === t.culprit.service && e.version === t.culprit.to_version) + 1 : 0;

        const fmt = (e?: Event) => (e ? `${e.service} ${e.version} ${e.score >= 0 ? "+" : ""}${(100 * e.score).toFixed(1)} pts` : "none");
        console.log(
            `seed ${t.seed} [${t.split}] truth=${t.culprit ? t.culprit.service : "none"} | top: ${fmt(top)}` +
                `${predicted ? "" : " (below threshold)"} | rank of truth ${t.culprit ? rank || "not scored" : "-"} | ${outcome}`,
        );
        results.push({
            seed: t.seed, split: t.split, truth: t.culprit ? t.culprit.service : null, outcome,
            predicted: predicted ? { service: predicted.service, version: predicted.version, score: Number(predicted.score.toFixed(4)) } : null,
            rank_of_truth: t.culprit ? rank || null : null,
            events: events.map((e) => ({ service: e.service, version: e.version, score: Number(e.score.toFixed(4)) })),
        });
    }

    console.log(`\nSUMMARY [${SPLIT}] (${ALL_ERRORS ? "all errors" : "leaf errors"})`);
    console.log(`bad-deploy seeds: correct ${badCorrect}/${badTotal}`);
    console.log(`no-bad seeds: false alarms ${falseAlarms}/${noneTotal}`);
    console.log(`outcomes: ${JSON.stringify(outcomes)}`);
    console.log("Synthetic data, few seeds: NOT an accuracy number.");

    // Saved because the synthetic spans expire after 7 days (TTL).
    writeFileSync(RESULTS_FILE, JSON.stringify({ generatedAt: new Date().toISOString(), split: SPLIT, all_errors: ALL_ERRORS, results }, null, 2));
    console.log(`Saved: ${RESULTS_FILE.replace("..\\", "")}`);
}

main().catch((e) => { console.error(e); process.exit(1); });