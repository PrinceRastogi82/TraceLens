// Fault injector. Flips one flagd flag, sends our own checkout traffic, records ground truth.
// Run from the ingest folder. The ingest server and ClickHouse must already be running.
import { execSync } from "node:child_process";
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { runTraffic } from "./traffic";
import { MIN_RUN_SPANS } from "../constants"; // NEW: shared with detect.ts, replaces the hardcoded 50

const DEMO_DIR = process.env.DEMO_DIR ?? "C:\\Users\\prince rastogi\\projects\\opentelemetry-demo";
const FLAG_FILE = `${DEMO_DIR}\\src\\flagd\\demo.flagd.json`;
const CH_URL = process.env.CH_URL ?? "http://localhost:8123/";
const FAULTS_FILE = "..\\bench\\faults\\faults.json"; // relative to the ingest folder

// NEW: the fault flags we use. All must be "off" before a run starts (checked in main).
const FAULT_FLAGS = ["cartFailure", "paymentFailure", "adFailure", "recommendationCacheFailure", "productCatalogFailure"];

// Usage: npx tsx ..\bench\faults\inject.ts <flag> <variant> <culprit_service> [minutes_each] [split]
const [flag, variant, culprit, minArg, splitArg] = process.argv.slice(2);
if (!flag || !variant || !culprit) {
    console.error("usage: inject.ts <flag> <variant> <culprit_service> [minutes_each] [tune|test]");
    process.exit(1);
}
const MINUTES = Number(minArg ?? 3); // guess, not tuned
const WARMUP_S = 30; // guess: lets traffic reach every service before the baseline window

// NEW: which set this run belongs to. Default is "test" so a new run can never end up in the tuning set by accident.
const SPLIT = splitArg ?? "test";
if (SPLIT !== "tune" && SPLIT !== "test") {
    console.error(`split must be "tune" or "test", got "${SPLIT}"`);
    process.exit(1);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const demo = (cmd: string) => execSync(cmd, { cwd: DEMO_DIR, stdio: "inherit" }); // docker compose needs the demo folder

async function chQuery(sql: string): Promise<string> {
    const res = await fetch(CH_URL, {
        method: "POST",
        headers: { "X-ClickHouse-User": "dev", "X-ClickHouse-Key": "dev" },
        body: sql,
    });
    if (!res.ok) throw new Error(`ClickHouse ${res.status}: ${await res.text()}`);
    return (await res.text()).trim();
}

// Error spans and total spans for one service in [fromMs, toMs).
async function countWindow(service: string, fromMs: number, toMs: number) {
    // numbers and service name come from our own CLI args, so inline is fine here
    const out = await chQuery(
        `SELECT countIf(status_code = 2), count() FROM spans WHERE service = '${service}' ` +
            `AND start_time >= fromUnixTimestamp64Milli(toInt64(${fromMs})) ` +
            `AND start_time < fromUnixTimestamp64Milli(toInt64(${toMs})) FORMAT TSV`,
    );
    const [errors, total] = out.split("\t").map(Number);
    return { errors, total };
}

// Sets defaultVariant of one flag. Parse + rewrite keeps the JSON valid, but may change the file's formatting.
function setVariant(name: string, value: string) {
    const doc = JSON.parse(readFileSync(FLAG_FILE, "utf8"));
    const f = doc.flags?.[name];
    if (!f) throw new Error(`flag ${name} not found in ${FLAG_FILE}`);
    if (!(value in f.variants)) throw new Error(`variant ${value} not in ${Object.keys(f.variants).join(", ")}`);
    f.defaultVariant = value;
    writeFileSync(FLAG_FILE, JSON.stringify(doc, null, 2) + "\n", "utf8");
}

// NEW: refuse to start if any fault flag is already on. This script restores the flag file to "whatever it
// was at the start", so a flag left on by an earlier interrupted run would be kept as "original" forever.
function assertFlagsOff(): void {
    const doc = JSON.parse(readFileSync(FLAG_FILE, "utf8"));
    const notOff = FAULT_FLAGS.filter((n) => doc.flags?.[n] && doc.flags[n].defaultVariant !== "off");
    if (notOff.length > 0) {
        throw new Error(`flags not "off" before the run: ${notOff.join(", ")}. Fix the flag file first (e.g. git checkout in the demo folder).`);
    }
}

async function main() {
    assertFlagsOff(); // NEW: runs before anything is changed, so nothing needs restoring if it throws
    const original = readFileSync(FLAG_FILE, "utf8"); // backup so we always restore the exact original
    try {
        demo("docker compose stop load-generator"); // our traffic only, so both windows are comparable
        console.log(`warm-up ${WARMUP_S}s...`);
        await runTraffic(WARMUP_S * 1000);

        const baseStart = Date.now();
        console.log(`baseline: ${MINUTES} min, flag off`);
        const baseTraffic = await runTraffic(MINUTES * 60_000);
        const baseEnd = Date.now();

        setVariant(flag, variant);
        demo("docker compose restart flagd"); // reload not verified, so restart to be sure
        await sleep(15_000); // guess: time for flagd to come back
        const faultStart = Date.now();
        console.log(`fault ${flag}=${variant}: ${MINUTES} min`);
        const faultTraffic = await runTraffic(MINUTES * 60_000);
        const faultEnd = Date.now();

        await sleep(5_000); // lets the batcher flush the last spans before we count
        const base = await countWindow(culprit, baseStart, baseEnd);
        const fault = await countWindow(culprit, faultStart, faultEnd);

        // Ground truth is written by the script, never by hand.
        const dir = dirname(FAULTS_FILE);
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        const all = existsSync(FAULTS_FILE) ? JSON.parse(readFileSync(FAULTS_FILE, "utf8")) : [];
        all.push({
            flag, variant, culprit_service: culprit,
            split: SPLIT, // NEW: "tune" or "test", decided before the run, stored by the script
            baseline_start_ms: baseStart, baseline_end_ms: baseEnd,
            fault_start_ms: faultStart, fault_end_ms: faultEnd,
            observed: { baseline: base, fault },
            traffic: { baseline: baseTraffic, fault: faultTraffic },
            data: "synthetic traffic script on the real demo, simulated fault via flagd",
        });
        writeFileSync(FAULTS_FILE, JSON.stringify(all, null, 2), "utf8");

        const rate = (c: { errors: number; total: number }) => (c.total ? ((100 * c.errors) / c.total).toFixed(1) + "%" : "n/a");
        console.log(`\nsplit: ${SPLIT}`);
        console.log(`${culprit} baseline: ${base.errors}/${base.total} error spans (${rate(base)})`);
        console.log(`${culprit} fault:    ${fault.errors}/${fault.total} error spans (${rate(fault)})`);
        console.log("checkout baseline:", JSON.stringify(baseTraffic));
        console.log("checkout fault:   ", JSON.stringify(faultTraffic));
        console.log(`if both totals are tiny (<${MIN_RUN_SPANS}), traffic did not reach this service: the run is not usable.`);
    } finally {
        writeFileSync(FLAG_FILE, original, "utf8"); // flag back to the original even if something failed
        try { demo("docker compose restart flagd"); } catch {}
    }
}

main().catch((e) => { console.error(e); process.exit(1); });