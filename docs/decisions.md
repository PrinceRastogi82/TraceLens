## ClickHouse version: pinned to 26.3.57
- Reason: reproducible benchmarks
- Chosen because: 26.3 is the newer LTS line (25.8's 12-month window likely ended Aug 2026)
- Verified: SELECT version() printed 26.3.57.12

## Batch rows across requests before inserting into ClickHouse

Decision: the ingest server collects rows from concurrent requests and flushes one insert when 2000 rows are queued or 50 ms have passed. A request gets its reply only after its rows are inserted (or the insert failed).

Why: measured. Per-request inserts reached a median 4516 spans/s; batching reached 7195 spans/s (about 1.6x) with lower p50 latency. Real Collector requests carried only 4-10 spans, so per-request inserts would be the slow case.

Rejected:
- Reply before the insert: faster replies, but spans are lost silently if the server dies, and the loss counters would be wrong.
- No batching: 1.6x slower in the benchmark.

Costs: up to 50 ms extra latency on a quiet server, rows held in memory until flush, and one failed insert returns 503 for every request in that batch.

Open: 2000 and 50 ms come from a 3-setting sweep, not tuning. Low-load latency and memory were not measured.

status.message stored as String column (status_message), truncated at 1000 chars (a guess, not measured).
Attributes stay Map(String,String): int/bool/double types are lost; numeric filters need toInt32OrNull(attributes['key']).

Overview: counts and p50/p95/p99 are over whole-trace duration, computed with quantileExact on the spans table. Mixed bench, hand-made and demo data makes the numbers meaningless; page says so. Needs a per-service view to separate them.

Services: per-service stats over spans (count, distinct traces, error spans, p50/p95 span duration). Duration is per span, not per trace. bench-* services are hidden on screen by default using the name prefix, which is only our own naming convention.

- Services page: latency per-span hai (Overview ka latency per-trace hai). bench-* services default se hidden, checkbox se dikhti hain.
- Services status: PARTIAL. Counts synthetic data pe dikhe aur sahi lage, lekin ClickHouse se cross-check nahi kiya. p50/p95 unverified (bench ke saare spans 5 ms hain). Dependency map abhi nahi bana.

- Dependency edges: parent-child self-join, sirf alag-service pairs. Orphan spans ke edges miss hote hain. Join ki memory aur time unmeasured.

- service.version resource se alag column (LowCardinality) mein store hota hai. Purane rows mein khaali. Demo mein sab services ka version 3.1.0 hai, isliye deploy changes Phase 3 harness simulate karega.

- Detector operation (span name) level par dekhega, sirf service level par nahi: cartFailure ka asar sirf cart ke EmptyCart span mein dikha, service error rate 0.1% raha.


## Tune / test split (planned in the handoff notes before the test runs; written down after)
Tune set: paymentFailure 100%, paymentFailure 25%, cartFailure 50%, cartFailure 100% (ye detector v3 ke time dekhe ja chuke hain).
Test set: paymentFailure 50% and adFailure (one valid run each so far). New runs go to the test set, and detect.ts is not tuned after them.
3 culprit services are covered (payment, cart, ad), each with very few valid runs, so no accuracy number is quoted.


## Deploy detector frozen before the test run
deploy-detect.ts (thresholds 0.05 and 50 spans, both untuned guesses) was committed and pushed after the tune run and before the test seeds were run. The split is fixed in deploy-gen.ts (seeds 1-5 tune, 6-15 test).
The test seeds turned out easier than the tune seeds (smallest bump +25 points vs +10). Decision: do not add harder test seeds now and do not quote an accuracy number. The limit is written in the README.
Real demo has no deploys, so the deploy detector is validated on synthetic data only.