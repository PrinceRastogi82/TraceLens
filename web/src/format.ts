// Shared display helpers, so each page does not keep its own copy.

// null means "no data" and must not be shown as 0.
export function fmtDuration(ns: number | null): string {
    if (ns === null) return "n/a";
    const ms = ns / 1e6; // nanoseconds to milliseconds
    return ms >= 1000 ? `${(ms / 1000).toFixed(2)} s` : `${ms.toFixed(ms < 10 ? 2 : 1)} ms`;
}

// A rate between 0 and 1 shown as a percent. null again means "no data".
export function fmtPercent(rate: number | null): string {
    return rate === null ? "n/a" : `${(rate * 100).toFixed(1)}%`;
}

// start_ns is text because unix nanoseconds do not fit a JS number, so convert with BigInt.
export function fmtTime(startNs: string): string {
    return new Date(Number(BigInt(startNs) / 1_000_000n)).toLocaleString();
}