## Setup notes
- Pinned ClickHouse to 26.3.57, first tried 25.8.33 (details in decisions.md)
- down -v deletes the volume, so my table was gone
- SQL goes inside clickhouse-client, docker commands go in PowerShell

## Step 2d: How MergeTree works
- ORDER BY stores rows sorted on disk, so filters on the first columns are fast.
- Every INSERT makes a small part, so the ingest server must batch inserts.
- index_granularity 8192 = rows per block (confirmed in Step 3: 6 x 8192 = 49,152).

## Step 3: ORDER BY experiment
- trace_id lookup read 5M rows (full scan) because it's the 3rd ORDER BY column; service+time read only 49K.
- Bloom filter: 163K rows for +5% storage. Projection: 24K rows for +81% storage. Chose bloom (details in decisions.md).
- Mistakes: ran SQL in PowerShell; first "before" size was wrong because the index already existed.

## Step 6a: First OTLP receiver (ingest/src/index.ts)
- Small Node http server: accepts POST /v1/traces on port 4318, anything else gets 404.
- Body arrives in chunks: collect them (req.on "data"), use them when "end" fires, then reply 200 so the sender knows it was accepted.
- Tested: /v1/traces worked, /wrong gave 404.

## Step 6b: Parse OTLP JSON
- OTLP JSON is nested: resourceSpans > scopeSpans > spans; service name is in resource attributes (service.name). Read it with 3 loops.
- Times are nanosecond strings -> BigInt, duration = end - start. try/catch returns 400 instead of crashing on bad input.

## Step 6c: Real demo traces to my server
- Kiya: OTel Demo ke Collector se real traces apne ingest server (port 4318) tak bheje, extras file mein otlp_http exporter jodkar.
- Seekha: Collector lists replace karta hai (isliye purane exporters dobara likhe), host.docker.internal kaam karta hai, trace IDs hex text mein aate hain, aur har request mein sirf 4-10 spans aate hain (batch insert zaroori).
- Galti: socha tha container chal raha hai, par demo band tha; docker ps pehle check karna chahiye. Demo + har span print karne se laptop hang hua.

## Step 7: Ingest server to ClickHouse
- Kiya: ingest server ko ClickHouse se joda (mapSpan.ts, clickhouse.ts, index.ts), ek request ke saare spans ek batch insert mein.
- Seekha: DateTime64(9) ko "seconds.9digits" text chalta hai, hex IDs ko convert nahi karna padta (String columns), parse error 400 aur DB error 503 alag hone chahiye.
- Galti: tsc pass hone ko "code badal gaya" maan liya, jabki index.ts mein naya code tha hi nahi; Node ko restart karna padta hai.

## Step 8: Loss accounting
- Kiya: ingest server mein loss accounting lagayi (stats.ts, GET /stats), received = inserted + dropped.
- Seekha: ClickHouse band karke jaanbujhkar insert fail karaya, to 503 aaya aur insert_failed counter badha; counters memory mein hain, restart par zero.
- Galti: naya code lagaye bina purana server chalate rahe, isliye "received" wali purani line dikhti rahi.

## Step 9: Ingest benchmark
- Kiya: bench/ingest-bench.ts banayi, 3 runs x 16000 spans, median 1722 spans/s, p50 185.6 ms, 0 dropped, ClickHouse count = sent.
- Seekha: concurrency 2 par 2275 spans/s aur p50 70 ms tha, concurrency 4 par throughput ghata aur latency badhi (wajah abhi pata nahi).
- Galti: bench folder ka apna tsconfig nahi tha, isliye VS Code mein red lines aayi; aur pehle ulajh gaya ki benchmark kaun se terminal mein chalana hai.

## Step 10: Batcher
- Kiya: ingest server mein batcher.ts lagaya (2000 rows ya 50 ms par ek insert), 6 runs mein median 7195 vs 4516 spans/s (about 1.6x), 0 dropped.
- Seekha: concurrency badhane se latency aur throughput dono badalte hain; pehle ka "2 se 4 par throughput ghata" wala andaaza galat tha; 1 run se number pakka nahi hota.
- Galti: server (setting ke saath) aur benchmark alag terminals mein chalte hain, ye pehle ulajh gaya.

## Step 11: Trace-by-ID benchmark
- Kiya: bench/fetch-bench.ts banayi, 1.92M rows par 3 runs x 200 lookups: bloom ON p50 9.9 ms vs OFF 17.0 ms, rows read 57,344 vs 1,920,002.
- Seekha: rows_read ne index ka saboot diya (33x kam), par latency sirf 1.7x behtar hui (cache garam, fixed ~10 ms ka kharcha, ye andaaza hai).
- Galti: is step mein koi badi galti nahi hui.

## Step 11a: Real demo try (RAM problem)
- Kiya: demo ka halka subset chalane ki koshish ki; RAM 92% tak gayi (Task Manager: VmmemWSL 3.6 GB, Brave 1.3 GB, VS Code 1 GB).
- Seekha: docker compose stop poore project ke containers dikhata hai, isse "kaun se start hue" ka saboot nahi milta; 4 compose files milke 28 services hain; .wslconfig me memory cap ka idea mila (bana ya nahi, verify nahi hua).
- Galti: --no-deps par bharosa kiya, docker ps se check nahi kiya; benchmark demo folder se chala diya (ERR_MODULE_NOT_FOUND), prompt ka folder dekhna chahiye tha.

## Step 11b: Shape test and status_message
- Kiya: bench/shape-test.ps1 (hand-made OTLP JSON, 5 spans) se parent-child, status_code aur status message check kiye; status_message column ALTER se jodi aur mapSpan.ts + schema me daali (1000 chars par truncate, ye andaza hai).
- Seekha: root span ka parent_span_id dono forms (field gayab, "" explicit) me khali string store hota hai; attributes sab String ban jaate hain (int/bool/double type kho jaata hai); pehle table ALTER, phir code restart.
- Galti: ALTER chalaye bina query chalayi to "Unknown identifier" aaya; pehle status message store hi nahi ho raha tha.

## Step 12: Trace API
- Kiya: alag trace API banayi, parent-child se tree aur offset nikaala, 400/404/503 test kiye.
- Seekha: nayi folder ko apna package.json chahiye; npx ka dummy tsc aa sakta hai.
- Galti: ClickHouse band tha to health 503 aaya, pehle docker ps dekhna chahiye tha.

## Step 13: Waterfall UI
- Kiya: Vite + React ka web folder banaya, trace API se waterfall dikhaya (3 spans, error span laal, click par "timeout" dikha).
- Seekha: Vite proxy se dev me CORS nahi lagta; terminal ka folder galat ho to "Missing script" aata hai.
- Galti: API terminal band thi to 502 aaya; pehle docker, API, phir Vite start karna chahiye.

## Step 14: Layout + Tailwind
- Kiya: Tailwind v4 (@tailwindcss/vite) aur react-router lagaya, sidebar with status badges (implemented / planned / unavailable), dark/light toggle, /traces/:id route banaya.
- Seekha: Tailwind v4 me config file nahi, Vite plugin + CSS me @import "tailwindcss"; trace ka URL refresh karne par bhi wahi trace kholta hai.
- Galti: Add-Content se .gitignore ki line chipak gayi (check-ignore se pata chala); npm run check root folder se chalaya (Missing script).

## Step 15: Trace search
- Kiya: GET /api/traces (range, service, error, min_ms, limit/offset) aur Trace Explorer table banayi, filters URL me rakhe.
- Seekha: ek span-table se trace list GROUP BY trace_id se banti hai; limit+1 se has_more milta hai (total count nahi); errors-only filter UI me pass hua.
- Galti: Vite start kiye bina browser me "refused to connect" dekha; baaki search tests (service, min duration, Back, Next, abc) aur 7d timing abhi verify nahi hue.

## Step 15b: Real demo data check
- Kiya: table me pehle se padi demo spans check ki (bench-* chhodke): 11,425 spans, 15 services; parent_span_id ki length sirf 0 ya 16; status_code sirf 0/1/2.
- Seekha: real root bhi khali string hai (waterfall ka maanna sahi); 388 orphan spans (3.4%): frontend 190, frontend-proxy 107, recommendation 76, cart 10, flagd 4, checkout 1; wajah abhi pata nahi (missing services, lost spans ya browser parents, teeno guess).
- Galti: pehle "real traffic kabhi test nahi hua" likha tha jabki data table me pehle se tha; purane rows me status_message khali hai kyunki column baad me jodi; Collector retry aur loss abhi bhi unverified.

## Step 16: Overview
- Kiya: /api/overview aur Overview page banaya (cards, recent errors, 380 ms single timing).
- Seekha: mixed data me p50, p95, p99 teeno 12.0 ms aaye (wajah andaza hai: bench traces zyada, verify nahi); numbers ke saath data ka mix bhi dekhna padta hai.
- Galti: bench + hand-made + demo data mix hone se numbers ka matlab nahi, ye pehle nahi socha; cross-check query (trace aur error trace count) abhi baaki hai.

## Step 17: Services page
Kiya: /api/services aur Services page banaya (span count, trace count, error %, p50/p95), bench-* ko checkbox se hide kiya.
Seekha: ek GROUP BY service query se poori service list banti hai; span ki duration me uske child calls ka time bhi hota hai.

## Step 18: Dependency edges (SQL)
Kiya: parent-child self-join se service edges nikale (caller, callee, calls, errors), bench data pe chalaya.
Seekha: child.parent_span_id = parent.span_id aur same trace_id pe join karne se alag-service wale pairs hi edge bante hain.
Galti: bench ko chain samjha, wo star nikla; multi-hop abhi untested hai.

## Step 19: /api/dependencies
Kiya: edge query ko api/src/dependencies.ts mein daala aur /api/dependencies route banaya; browser mein bench data pe check kiya.
Seekha: join ke dono sides mein sirf zaroori columns select karo, kyunki right side RAM mein rehti hai.
Galti: parseSearch ka param naam dekhe bina range=7d guess kiya; chal gaya, par guess hi tha.

## Step 20: Calls table on Services page
Kiya: Services page pe "Calls between services" table banayi (alag state, alag fetch), bench-* checkbox se hide hoti hai.
Seekha: do alag requests ke liye alag state rakho, taaki ek fail ho to doosri table na gire.
Galti: Vite wale terminal mein npm run check chala diya, server band ho gaya; Vite ka terminal alag rakho.

## Step 21: Collector crash fix + real edges
Kiya: otel-collector crash-loop theek kiya (extras ki traces list mein purana otlp_grpc/jaeger hata diya), phir real traffic se Services page pe edges dekhe.
Seekha: extras ki exporters list base config ki list ko replace karti hai, isliye usme sirf wahi naam hon jo base mein defined hain.
Galti: demo ka config version badal chuka tha aur maine purani extras file check kiye bina chalayi; pehle docker logs dekhna chahiye tha.

## Step 22: service.version store karna
Kiya: service_version column (ALTER) joda, mapSpan.ts aur index.ts mein resource se service.version padha.
Seekha: version resource attribute hota hai, span attribute nahi, isliye span ke attributes mein khaali aata tha; resource ke level par ek baar padhna kaafi hai.
Galti: nahi hui, par pehle check kiya ki purana attribute khaali tha (andaza sahi nikla).

## Step 23: Fault harness (inject.ts + traffic.ts)
Kiya: bench/faults/inject.ts (flagd flag badalta hai, ground truth faults.json mein likhta hai) aur traffic.ts (khud cart+checkout traffic bhejta hai) banaye; paymentFailure=100% pe baseline 0/1480 vs fault 214/216 error spans.
Seekha: load-generator checkout tak kam pahunchta tha, isliye apna traffic script chahiye; fault ke baad total spans ghat jaate hain, to rate dekhna hoga, count nahi.
Galti: pehle manual flag tests mein file save kiye bina fault test kiya; aur recommendation/cart flags pe waqt gaya, jabki payment flag clean tha.

## Step 24: Detector v1
Kiya: bench/detect.ts banaya, har fault run mein (service, operation) ke error rate ka farq nikala, ground truth se match kiya; top-1 0/4, top-3 3/4 (tuning set).
Seekha: sabse bahar ki service (frontend-proxy) har error upar tak dikhati hai, isliye sirf rate se cause aur symptom alag nahi hote.
Galti: socha tha service level error rate kaafi hoga; cart ka asar sirf EmptyCart operation mein tha.

## Step 25: Leaf-error fix
Kiya: detect.ts mein sirf wo error ginay jinke neeche koi error-child nahi; top-1 0/4 se 2/4, top-3 3/4 (tuning set).
Seekha: outer service (frontend-proxy) ka error neeche wale ka symptom hai, leaf errors se blame neeche jaata hai.
Galti: pehla unusable run faults.json mein reh gaya, detector ke count ko kharab karta hai.

## Step 26: Skip rule
Kiya: detect.ts mein skip rule joda: culprit ke 50 se kam spans wale run ginti se bahar; used 3, skipped 1, top-1 2/3, top-3 3/3 (tuning set).
Seekha: unusable run ko haath se delete karne ki jagah detector mein rule rakha, taaki ground truth file script ki hi rahe.
Galti: 50 ka threshold inject.ts aur detect.ts dono mein alag likha hai, ek jagah hona chahiye.


## Step 27: Valid payment 50% test run
Kiya: flag off karke demo theek kiya, ingest dobara chalaya, phir paymentFailure 50% ka ek valid run liya: payment 0/1806 baseline, 812/1532 fault, detector rank 1.
Seekha: run se pehle flag file, ingest /stats aur unhealthy containers check karne chahiye, aur detect.ts ko test run dekhne ke baad nahi badalna.
Galti: pichhle run se paymentFailure 50% on reh gaya tha (shayad interrupted run se, UNVERIFIED), ek run ingest band hone par chala gaya, aur maine bina check kiye quote/email ko wajah maan liya, jo galat nikla.


## Step 28: Ad culprit and README update
Kiya: health.ts gate banaya, traffic.ts mein ad requests wapas jode, inject.ts mein split aur flag-off check joda, phir adFailure ka valid run liya (ad 0/1241 vs 44/963, detector rank 1). README aur decisions.md update kiye aur push kiya.
Seekha: ad start karne ke baad lagbhag 2 minute tak uske saare requests fail hote hain, isliye run se pehle gate chalana zaroori hai. PowerShell mein `curl.exe` use karna hai, aur har command sahi folder se chalani hai.
Galti: maine "ad band tha ingest ki wajah se" aur "quote/email band the" jaise guess pehle fact ki tarah bole, dono galat ya unverified nikle. decisions.md ki heading mein "before" likhna bhi galat tha, wording theek ki.



## Step 29: Synthetic deploys and deploy detector
Kiya: deploy-gen.ts se 15 synthetic seeds banaye (tune 1-5, test 6-15, decoys ke saath), deploy-detect.ts banaya, tune par ablation chalaya (leaf 4/4 vs all-errors 3/4), commit+push karke freeze kiya, phir test seeds par chalaya: 8/8 bad deploys, 0/2 false alarms.
Seekha: real demo mein koi deploy nahi hota (sab 3.1.0), isliye synthetic data hi raasta hai, aur uska label hamesha likhna hai. Test run se pehle detector commit karna zaroori hai, aur test ki mushkil bhi check karni chahiye.
Galti: test seeds tune se aasaan nikle (sabse chhota bump +25, tune mein +10), generator ke random bumps pe control nahi rakha. Ingest start karna bhool gaya aur test command ek baar extra chala di (code nahi badla).

## Step 30: Deployments page, dev scripts, cross-checks, README
Kiya: /api/deployments aur web Deployments page banaya (synthetic data par chalta hai, 27 deploys mein se 12 flagged), dev.ps1 aur stop.ps1 se ek command mein start/stop (stop ke baad start karne par data bacha raha). Overview, Services (p50/p95 vs quantileExact) aur 2 real traces ki waterfall ko ClickHouse se cross-check kiya. README ko poora honest banaya: Data labels, known limits, aur Measured numbers ko bench/RESULTS.md se line-by-line match kiya (no-batching ke p95/p99 270.7 / 319.4 ms bhare, run date 2026-11-19 aur "historical" note joda).
Seekha: Overview ke 126,276 traces mein se 43,200 (lagbhag 34%) synthetic dg* hain, isliye error rate demo ke baare mein kuch nahi batata. Cross-check mein chhota fark live traffic ki wajah se aaya, ye maine verify nahi kiya. Deployments page ka window rule deploy-detect.ts se alag hai, to dono ke nateeje alag ho sakte hain. Diff dekhe bina commit nahi karna chahiye: README ki ek line edit karte waqt do tukdon mein toot gayi thi, diff se pakdi gayi.
Galti: Trace Explorer ke filters (service, error, min duration, paging, Back) systematically test nahi kiye, README mein "not tested" likha hai. "1.92M benchmark rows expire ho chuki hain" wali line meri inference hai (runs 2026-11-19, TTL 7 din); ClickHouse band tha, count check nahi hua, UNVERIFIED hai.

## Step 31: Trace Explorer manual tests, Back button fix
Kiya: Trace Explorer ke filters haath se test kiye: service (cart), empty result message, errors only, cart + errors, min duration 1000 ms, min_ms=abc par HTTP 400, paging (page size 25, do API calls ka overlap=0), aur Back button. Back par filters reset hote the, wajah TraceDetail ka "← Traces" link tha jo seedha /traces par jaata tha. Fix: link history mein peeche jaata hai (navigate(-1)), seedha khola gaya link pe /traces par fallback. Do Tailwind min-w classes bhi canonical kiye. README Known limits update kiye aur screenshots section joda.
Seekha: TraceExplorer.tsx ka code pehle se sahi tha (URL source of truth), maine bina file dekhe ghalat andaza lagaya tha ki fix us file mein hoga. Offset paging live data par rows repeat kar sakti hai: UI mein ~7 rows repeat dikhi, par do API calls back to back mein overlap=0 aaya. Service filter exact match hai (typo "chart" par empty result aaya).
Galti: Overlap ka karan (naye traces aana) meri andaza hai, UI mein reproduce nahi kiya. Back fix `window.history.state.idx` par tika hai, ye React Router ki internal detail hai aur version badalne par toot sakti hai. 10,000-span cut-off abhi bhi real trace par test nahi hua (orphan spans baad mein test hue, Step 32 mein).

## Step 32: Waterfall orphan test, README cleanup
Kiya: Real demo data mein orphan spans SQL se dhundhe (7 din, dg* aur bench-* chhodkar): teen traces mile, 11, 7 aur 7 orphans ke saath. Sabse bade trace (207 spans) ko waterfall mein khola: header mein "11 orphan (parent not stored)" aaya, jo SQL ke 11 se match karta hai, aur har orphan row par "(orphan)" label laga. Page crash nahi hua. README ka waterfall bullet "two traces" se "three traces" kiya, aur notes Step 31 ki Galti line sahi ki.
Seekha: Pehli query (1 din) khaali aayi, 7 din par orphan mile, yaani time window ka farq padta hai. API aur ClickHouse ki orphan definition same hai. Is trace ki duration ~20,667 s hai (history #15 wali anomaly), isliye bars sab left edge par dikhte hain aur position padhna mushkil hai.
Galti: Maine pehle notes ki ek line aadhi purani chhod di thi (commit mein sirf README gaya), diff dekhkar pakdi. 10,000-span cut-off real trace par test nahi hua (is trace mein sirf 207 spans). Kuch orphan labels (orph...) lambe naam par kat jaate hain, cosmetic.

## Step 33: Formatter cleanup, bench type check
Kiya: Overview.tsx ka local fmtDuration hataya aur fmtDuration/fmtTime ko web/src/format.ts se import kiya. TraceExplorer.tsx ka local fmtTime bhi hataya. Pehle dono fmtDuration ki body line-by-line milayi, taaki numbers na badlein. npm run check (web) aur bench type check (npx tsc --noEmit -p ..\bench\tsconfig.json) dono clean. Browser mein Overview (p95 9.22 s, p99 19048.50 s) aur Traces ke Start times pehle jaise dikhe.
Seekha: Refactor se pehle dono functions ki body milana zaroori tha; type check runtime ka format nahi pakadta, isliye browser mein numbers bhi dekhe. npm run check hamesha web/ folder se chalta hai, root se "Missing script" aata hai (ye galti do baar hui).
Galti: fmtMs abhi bhi sirf TraceExplorer.tsx mein hai (ek hi jagah, isliye chhoda). Services.tsx, Deployments.tsx, TraceDetail.tsx ke formatters maine search mein nahi dekhe, unmein duplicate ho sakta hai (UNVERIFIED).