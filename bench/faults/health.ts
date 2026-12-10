// Quick health gate: 30 s of our own traffic, prints the counts and a verdict.
// Changes nothing (no flags, no containers). Run from the ingest folder before every fault run.
import { runTraffic } from "./traffic";

const SECONDS = 30; // guess: healthy runs earlier did ~150 checkouts per 30 s, so this is plenty
const MIN_CHECKOUTS = 20; // guess: fewer attempts than this means the demo is too slow for a valid run
const MAX_FAIL_RATE = 0.05; // same 5% as detect.ts (duplicated for now, to be merged into constants.ts)

async function main() {
    const s = await runTraffic(SECONDS * 1000);
    console.log(JSON.stringify(s));
    const attempts = s.checkout_ok + s.checkout_fail;
    const failRate = attempts > 0 ? s.checkout_fail / attempts : 1; // no attempts counts as fully failed
    const healthy = attempts >= MIN_CHECKOUTS && failRate <= MAX_FAIL_RATE;
    console.log(
        `checkout attempts ${attempts}, fail rate ${(100 * failRate).toFixed(1)}% -> ` +
            (healthy ? "HEALTHY" : "NOT HEALTHY: do not start a fault run"),
    );
}

main().catch((e) => { console.error(e); process.exit(1); });