// Synthetic deploy generator. Sends fake traces to ingest with a version change ("deploy") inside each run.
// ALL data from this file is SYNTHETIC: service names start with "dg<seed>-" and every span has attribute
// dgen.synthetic=deploy-gen. The real demo has no deploys (every service sends 3.1.0), so this is the only
// way to test deploy-aware detection. It tests the detector's LOGIC, not how it behaves on real systems.
// Usage (from the ingest folder): npx tsx ..\bench\deploy-gen.ts <firstSeed> [lastSeed]
// Needs: ClickHouse and the ingest server running. Writes ground truth to bench\deploy-truth.json (never edit by hand).
import { readFileSync, writeFileSync, existsSync } from "node:fs";

const INGEST = "http://localhost:4318";
const CH = "http://localhost:8123/";
const CH_HEADERS = { "X-ClickHouse-User": "dev", "X-ClickHouse-Key": "dev" };
const TRUTH_FILE = "..\\bench\\deploy-truth.json"; // relative to the ingest folder

// All numbers below are MY choices (guesses), not tuned against any detector. They set how hard the test is.
const HALF_MS = 6 * 60_000; // minutes of data before the deploy, and the same after it
const TOTAL_MS = 2 * HALF_MS;
const TRACE_INTERVAL_MS = 250; // one trace every 250 ms = 4 traces/s, so 2880 traces and 14,400 spans per seed
const BASE_ERROR = 0.01; // normal error rate of every service
const BUMPS = [0.1, 0.25, 0.5]; // how much the bad deploy adds to the culprit's error rate
const DRIFT_BUMPS = [0.1, 0.25]; // how much the no-deploy "drift" service adds
const TRACES_PER_REQUEST = 50; // 250 spans per HTTP request
const CONCURRENCY = 4; // same as ingest-bench.ts
const LAST_TUNE_SEED = 5; // seeds 1..5 = tune, 6+ = test. Fixed here before any deploy detector exists.

type Key = "frontend" | "cart" | "checkout" | "payment" | "shipping";
const KEYS: Key[] = ["frontend", "cart", "checkout", "payment", "shipping"];

// Call tree of one trace. Parents come before children (the error propagation below relies on this order).
const SHAPE: { key: Key; parent: Key | null; offsetMs: number; durMs: number }[] = [
    { key: "frontend", parent: null, offsetMs: 0, durMs: 40 },
    { key: "cart", parent: "frontend", offsetMs: 2, durMs: 10 },
    { key: "checkout", parent: "frontend", offsetMs: 14, durMs: 25 },
    { key: "payment", parent: "checkout", offsetMs: 16, durMs: 12 },
    { key: "shipping", parent: "checkout", offsetMs: 30, durMs: 8 },
];

// Small seeded random generator (mulberry32). Same seed = same roles, same errors, same ids.
// Math.random() would make a run impossible to reproduce.
function rng(seed: number): () => number {
    let a = Math.imul(seed, 2654435761) | 0; // spreads small seeds (1, 2, 3...) apart
    return () => {
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

// Builds all HTTP request bodies for one seed, plus the ground-truth plan.
function generate(seed: number, runStart: number) {
    const rand = rng(seed);
    const pickIdx = (n: number) => Math.floor(rand() * n);
    const hex = (n: number) => Array.from({ length: n }, () => pickIdx(16).toString(16)).join("");
    const svc = (k: Key) => `dg${seed}-${k}`;

    // Roles: shuffle the services, then first = bad-deploy culprit, second = good deploy, third = drift.
    const order = [...KEYS];
    for (let i = order.length - 1; i > 0; i--) {
        const j = pickIdx(i + 1);
        [order[i], order[j]] = [order[j], order[i]];
    }
    const hasBad = seed % 5 !== 0; // seeds 5, 10, 15... have NO bad deploy (tests for false alarms)
    const culprit: Key | null = hasBad ? order[0] : null;
    const good = order[1];
    const drift = order[2];
    const bump = BUMPS[pickIdx(BUMPS.length)]; // drawn even when unused, so the random stream stays the same
    const goodMs = runStart + HALF_MS + (pickIdx(121) - 60) * 1000; // good deploy within +-60 s of the main deploy
    const driftMs = runStart + HALF_MS + (pickIdx(121) - 60) * 1000; // drift starts within +-60 s
    const driftBump = DRIFT_BUMPS[pickIdx(DRIFT_BUMPS.length)];
    const deployMs = runStart + HALF_MS; // the bad deploy happens exactly in the middle

    // Version and error rate are decided by the TRACE start time t (all spans of a trace share it).
    const versionOf = (k: Key, t: number) =>
        (k === culprit && t >= deployMs) || (k === good && t >= goodMs) ? "1.0.1" : "1.0.0";
    const errorProb = (k: Key, t: number) => {
        let p = BASE_ERROR;
        if (k === culprit && t >= deployMs) p += bump; // bad deploy raises errors
        if (k === drift && t >= driftMs) p += driftBump; // drift raises errors with NO version change
        return p;
    };

    const tag = seed.toString(16).padStart(8, "0"); // trace_ids start with this, so we can count them in ClickHouse
    const nTraces = TOTAL_MS / TRACE_INTERVAL_MS;
    const bodies: string[] = [];
    let spansSent = 0;

    for (let first = 0; first < nTraces; first += TRACES_PER_REQUEST) {
        // One OTLP "resource" per (service, version): the version is read from the resource, not from the span.
        const groups = new Map<string, { service: string; version: string; spans: any[] }>();
        for (let i = first; i < Math.min(first + TRACES_PER_REQUEST, nTraces); i++) {
            const t = runStart + i * TRACE_INTERVAL_MS + Math.floor(rand() * TRACE_INTERVAL_MS);
            const traceId = tag + hex(24); // 32 hex characters in total

            // Each service's own error draw, then propagate upward: a span fails if it failed itself or a child failed.
            const own: Record<string, boolean> = {};
            for (const n of SHAPE) own[n.key] = rand() < errorProb(n.key, t);
            const failed: Record<string, boolean> = {};
            for (let k = SHAPE.length - 1; k >= 0; k--) {
                const n = SHAPE[k];
                failed[n.key] = own[n.key] || SHAPE.some((c) => c.parent === n.key && failed[c.key]);
            }

            const ids: Record<string, string> = {};
            for (const n of SHAPE) ids[n.key] = hex(16);
            for (const n of SHAPE) {
                const startNs = BigInt(t + n.offsetMs) * 1000000n;
                const span: any = {
                    traceId,
                    spanId: ids[n.key],
                    parentSpanId: n.parent ? ids[n.parent] : "", // root spans use "" like the real data
                    name: `${n.key}-op`,
                    startTimeUnixNano: startNs.toString(),
                    endTimeUnixNano: (startNs + BigInt(n.durMs) * 1000000n).toString(),
                    status: failed[n.key] ? { code: 2, message: "synthetic error" } : { code: 1 },
                    attributes: [{ key: "dgen.synthetic", value: { stringValue: "deploy-gen" } }],
                };
                const version = versionOf(n.key, t);
                const gk = `${n.key}|${version}`;
                if (!groups.has(gk)) groups.set(gk, { service: svc(n.key), version, spans: [] });
                groups.get(gk)!.spans.push(span);
                spansSent++;
            }
        }
        bodies.push(
            JSON.stringify({
                resourceSpans: [...groups.values()].map((g) => ({
                    resource: {
                        attributes: [
                            { key: "service.name", value: { stringValue: g.service } },
                            { key: "service.version", value: { stringValue: g.version } },
                        ],
                    },
                    scopeSpans: [{ spans: g.spans }],
                })),
            }),
        );
    }

    // Ground truth, written to deploy-truth.json by the script.
    const plan = {
        seed,
        split: seed <= LAST_TUNE_SEED ? "tune" : "test",
        window: { start_ms: runStart, deploy_ms: deployMs, end_ms: runStart + TOTAL_MS },
        services: KEYS.map(svc),
        culprit: culprit
            ? {
                  service: svc(culprit), from_version: "1.0.0", to_version: "1.0.1", at_ms: deployMs,
                  error_rate_before: BASE_ERROR, error_rate_after: Number((BASE_ERROR + bump).toFixed(2)),
              }
            : null, // null = no bad deploy in this run
        good_deploy: { service: svc(good), from_version: "1.0.0", to_version: "1.0.1", at_ms: goodMs },
        drift: { service: svc(drift), at_ms: driftMs, error_rate_after: Number((BASE_ERROR + driftBump).toFixed(2)) },
        spans_sent: spansSent,
        data: "SYNTHETIC: generated by bench/deploy-gen.ts. Not real deploys. Latency and gradual rollouts are not modelled.",
    };
    return { bodies, plan, tag };
}

const getStats = async (): Promise<any> => (await fetch(`${INGEST}/stats`)).json();

async function countInClickHouse(tag: string): Promise<number> {
    const q = `SELECT count() FROM spans WHERE startsWith(trace_id, '${tag}')`;
    const res = await fetch(CH + "?query=" + encodeURIComponent(q), { headers: CH_HEADERS });
    return Number((await res.text()).trim());
}

// Sends all bodies with a few parallel workers, returns how many requests got each status code.
async function send(bodies: string[]): Promise<Record<string, number>> {
    const codes: Record<string, number> = {};
    let next = 0;
    async function worker() {
        while (next < bodies.length) {
            const body = bodies[next++];
            let status = "error";
            try {
                const res = await fetch(`${INGEST}/v1/traces`, {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body,
                });
                status = String(res.status);
                await res.arrayBuffer();
            } catch {}
            codes[status] = (codes[status] ?? 0) + 1;
        }
    }
    await Promise.all(Array.from({ length: CONCURRENCY }, worker));
    return codes;
}

async function main() {
    const first = Number(process.argv[2]);
    const last = Number(process.argv[3] ?? first);
    if (!Number.isInteger(first) || !Number.isInteger(last) || first < 1 || last < first) {
        console.error("usage: deploy-gen.ts <firstSeed> [lastSeed]   (seeds are whole numbers >= 1)");
        process.exit(1);
    }

    for (let seed = first; seed <= last; seed++) {
        const all: any[] = existsSync(TRUTH_FILE) ? JSON.parse(readFileSync(TRUTH_FILE, "utf8")) : [];
        // Same seed twice would insert duplicate spans, because MergeTree does not de-duplicate.
        if (all.some((r) => r.seed === seed)) {
            console.log(`seed ${seed}: already generated, skipped`);
            continue;
        }

        // Backdated: the whole run ends 1 minute in the past, so every timestamp is already "old".
        const runStart = Date.now() - TOTAL_MS - 60_000;
        const { bodies, plan, tag } = generate(seed, runStart);

        const before = await getStats();
        const codes = await send(bodies);
        const after = await getStats();
        const insertedDelta = after.spansInserted - before.spansInserted;
        const counted = await countInClickHouse(tag);

        const ok = counted === plan.spans_sent && Object.keys(codes).every((c) => c === "200");
        console.log(
            `seed ${seed} [${plan.split}] culprit=${plan.culprit ? plan.culprit.service : "none"} ` +
                `sent ${plan.spans_sent} inserted ${insertedDelta} counted ${counted} codes ${JSON.stringify(codes)} ${ok ? "OK" : "MISMATCH"}`,
        );
        if (!ok) {
            // Truth is NOT written for a failed run. Some spans of this seed may already be in ClickHouse.
            console.error("stopped: spans sent != spans counted, or a request did not return 200");
            process.exitCode = 1;
            return;
        }
        all.push(plan);
        writeFileSync(TRUTH_FILE, JSON.stringify(all, null, 2), "utf8"); // written only after the data is verified
    }
}

main().catch((e) => { console.error(e); process.exit(1); });