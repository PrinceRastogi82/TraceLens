// Sends product page + ad + cart + checkout requests to the demo's frontend-proxy, same flow as locustfile.py.
// Used instead of load-generator, because load-generator barely reached checkout/payment.
// NEW: ad requests are back (needed for adFailure). The traffic mix has now changed again, so runs recorded
// before this version used a different mix. Baseline and fault windows of one run always share the same mix.
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

const DEMO_DIR = process.env.DEMO_DIR ?? "C:\\Users\\prince rastogi\\projects\\opentelemetry-demo";
const BASE = process.env.DEMO_URL ?? "http://localhost:8080";

// Copied from locustfile.py (products list).
const PRODUCTS = [
    "0PUK6V6EV0", "1YMWWN1N4O", "2ZYFJ3GM2N", "66VCHSJNUP", "6E92ZMYYFZ",
    "9SIQT8TOJO", "L9ECAV7KIM", "LS4PSXUNUM", "OLJCESPC7Z", "HQTGWGPNH4",
];

// The one product that productCatalogFailure targets (from demo.flagd.json targeting).
const FAULT_PRODUCT = "OLJCESPC7Z";

// NEW: ad categories sent as contextKeys (from the earlier traffic.ts version). "None" is sent as plain text.
const AD_CATEGORIES = ["binoculars", "telescopes", "accessories", "assembly", "travel", "books", "None"];

// people.json holds email, address, userCurrency and creditCard, the body checkout expects.
const PEOPLE: any[] = JSON.parse(readFileSync(`${DEMO_DIR}\\src\\load-generator\\people.json`, "utf8"));

const pick = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// POST JSON, returns the HTTP status (0 on network error or timeout). Never throws.
async function post(path: string, body: unknown): Promise<number> {
    try {
        const res = await fetch(BASE + path, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify(body),
            signal: AbortSignal.timeout(15_000), // guess: checkout can be slow under a fault
        });
        await res.arrayBuffer(); // drain the body so the connection is released
        return res.status;
    } catch {
        return 0;
    }
}

// GET a path, returns the HTTP status (0 on network error or timeout). Never throws.
// fetch follows redirects by default, so the 308 on "/api/data/" is handled here (curl.exe needed -L).
async function get(path: string): Promise<number> {
    try {
        const res = await fetch(BASE + path, { signal: AbortSignal.timeout(15_000) });
        await res.arrayBuffer(); // drain the body so the connection is released
        return res.status;
    } catch {
        return 0;
    }
}

export interface TrafficStats {
    checkout_ok: number;
    checkout_fail: number; // non-2xx or network error. Expected to rise when payment fails.
    cart_fail: number;
    product_ok: number; // product page GETs that returned 2xx
    product_fail: number; // product page GETs that failed (expected for the fault product when productCatalogFailure is on)
    ad_ok: number; // NEW: ad GETs that returned 2xx
    ad_fail: number; // NEW: ad GETs that failed. Whether the frontend passes ad errors on as non-2xx is not verified.
}

// Runs `workers` parallel loops for durationMs.
// Each loop: view the fault product, view a random product, request ads, add one item to cart, checkout.
// workers=2 and the 200 ms pause are guesses: the demo containers have tiny memory limits.
export async function runTraffic(durationMs: number, workers = 2): Promise<TrafficStats> {
    const stats: TrafficStats = {
        checkout_ok: 0, checkout_fail: 0, cart_fail: 0, product_ok: 0, product_fail: 0, ad_ok: 0, ad_fail: 0,
    };
    const end = Date.now() + durationMs;

    async function viewProduct(id: string) {
        const s = await get("/api/products/" + id);
        if (s >= 200 && s < 300) stats.product_ok++;
        else stats.product_fail++;
    }

    // NEW: one ad request per loop, random category.
    async function requestAd() {
        const s = await get("/api/data/?contextKeys=" + pick(AD_CATEGORIES));
        if (s >= 200 && s < 300) stats.ad_ok++;
        else stats.ad_fail++;
    }

    async function loop() {
        while (Date.now() < end) {
            // The fault product is requested every loop, so the fault signal does not depend on luck.
            await viewProduct(FAULT_PRODUCT);
            await viewProduct(pick(PRODUCTS));
            await requestAd(); // NEW

            const user = randomUUID();
            const cartStatus = await post("/api/cart", {
                item: { productId: pick(PRODUCTS), quantity: 1 + Math.floor(Math.random() * 3) },
                userId: user,
            });
            if (cartStatus < 200 || cartStatus >= 300) {
                stats.cart_fail++;
                await sleep(200);
                continue; // no point checking out an empty cart
            }
            const status = await post("/api/checkout", { ...pick(PEOPLE), userId: user });
            if (status >= 200 && status < 300) stats.checkout_ok++;
            else stats.checkout_fail++;
            await sleep(200);
        }
    }

    await Promise.all(Array.from({ length: workers }, loop));
    return stats;
}