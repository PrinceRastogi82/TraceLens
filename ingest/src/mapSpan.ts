export interface SpanRow {
    trace_id: string;
    span_id: string;
    parent_span_id: string;
    service: string;
    service_version: string; // NEW: from the resource attribute service.version, "" when the sender gives none
    name: string;
    start_time: string;
    duration_ns: string;
    status_code: number;
    status_message: string;
    attributes: Record<string, string>;
}

// Guess, not measured: caps one free-text message so a huge error string cannot bloat a row.
const MAX_STATUS_MESSAGE_CHARS = 1000;

function toStatusCode(status: any): number {
    const code = status?.code;
    if (typeof code === "number") return code;
    if (code === "STATUS_CODE_OK") return 1;
    if (code === "STATUS_CODE_ERROR") return 2;
    return 0;
}

function toStatusMessage(status: any): string {
    const msg = status?.message;
    if (typeof msg !== "string") return "";
    return msg.length > MAX_STATUS_MESSAGE_CHARS ? msg.slice(0, MAX_STATUS_MESSAGE_CHARS) : msg;
}

function toAttributes(list: any[] | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const attr of list ?? []) {
        const v = attr.value ?? {};
        const raw = v.stringValue ?? v.intValue ?? v.doubleValue ?? v.boolValue;
        out[attr.key] = raw !== undefined ? String(raw) : JSON.stringify(v);
    }
    return out;
}

// NEW: reads one string attribute (like service.version) from a resource attribute list.
// Returns "" when the key is missing, so old senders without a version still work.
export function getResourceAttr(list: any[] | undefined, key: string): string {
    for (const attr of list ?? []) {
        if (attr.key === key) return String(attr.value?.stringValue ?? "");
    }
    return "";
}

function toDateTime64(unixNano: bigint): string {
    const secs = unixNano / 1000000000n;
    const nanos = unixNano % 1000000000n;
    return `${secs}.${nanos.toString().padStart(9, "0")}`;
}

// serviceVersion is optional, so the old two-argument calls still compile and store "".
export function mapSpan(span: any, service: string, serviceVersion: string = ""): SpanRow {
    const start = BigInt(span.startTimeUnixNano);
    const end = BigInt(span.endTimeUnixNano);
    return {
        trace_id: span.traceId,
        span_id: span.spanId,
        parent_span_id: span.parentSpanId ?? "",
        service,
        service_version: serviceVersion,
        name: span.name,
        start_time: toDateTime64(start),
        duration_ns: (end - start).toString(),
        status_code: toStatusCode(span.status),
        status_message: toStatusMessage(span.status),
        attributes: toAttributes(span.attributes),
    };
}