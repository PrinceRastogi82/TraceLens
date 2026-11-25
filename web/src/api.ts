export interface Span {
    span_id: string;
    parent_span_id: string;
    service: string;
    name: string;
    depth: number;
    offset_ns: number;
    duration_ns: number;
    status_code: number;
    status_message: string;
    attributes: Record<string, string>;
    orphan: boolean;
}

export interface Trace {
    trace_id: string;
    truncated: boolean;
    span_count: number;
    start_ns: string;
    duration_ns: number;
    orphan_count: number;
    spans: Span[];
}

export async function fetchTrace(id: string, signal?: AbortSignal): Promise<Trace> {
    const res = await fetch(`/api/traces/${encodeURIComponent(id)}`, { signal });
    if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try {
            const body = (await res.json()) as { error?: string };
            if (body.error) msg = body.error;
        } catch {
            // body was not JSON, keep the HTTP status text
        }
        throw new Error(msg);
    }
    return (await res.json()) as Trace;
}