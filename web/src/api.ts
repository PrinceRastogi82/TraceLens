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

export interface TraceSummary {
    trace_id: string;
    start_ns: string;
    duration_ns: number;
    span_count: number;
    error_count: number;
    services: string[];
    root_name: string;
}

export interface SearchResult {
    limit: number;
    offset: number;
    has_more: boolean;
    traces: TraceSummary[];
}

export interface SearchQuery {
    range: string;
    service: string;
    errorOnly: boolean;
    minMs: string;
    limit: number;
    offset: number;
}

export interface Overview {
    range_seconds: number;
    traces: number;
    error_traces: number;
    error_rate: number | null; // null when there are no traces
    p50_ns: number | null;
    p95_ns: number | null;
    p99_ns: number | null;
    recent_errors: TraceSummary[];
    query_ms: number;
}

export interface ServiceStat {
    service: string;
    span_count: number;
    trace_count: number;
    error_spans: number;
    error_rate: number | null; // share of spans that are errors, null when there are no spans
    p50_ns: number | null; // per span, not per trace
    p95_ns: number | null;
}

export interface ServicesData {
    range_seconds: number;
    truncated: boolean;
    services: ServiceStat[];
    query_ms: number;
}

// One service-to-service call edge (caller -> callee).
export interface DependencyEdge {
    caller: string;
    callee: string;
    calls: number;
    errors: number; // calls whose callee span had an error status
    error_rate: number | null; // null when calls is 0
}

// Reply of GET /api/dependencies.
export interface DependenciesData {
    range_seconds: number;
    truncated: boolean; // true when the API cut the list at 500 edges
    edges: DependencyEdge[];
    query_ms: number;
}

// NEW: leaf-error count and span count of one service on one side of a deploy.
export interface DeployCounts {
    errors: number;
    total: number;
}

// NEW: one deploy found in the data (a service started sending a new service.version).
export interface Deployment {
    service: string;
    from_version: string;
    to_version: string;
    at_ms: number; // first time the new version was seen, in Unix milliseconds
    window_ms: number; // length of the window used on EACH side of the deploy
    before: DeployCounts;
    after: DeployCounts;
    score: number | null; // error rate after minus before (a fraction), null when a side had too few spans
    above_threshold: boolean; // score >= thresholds.alarm
}

// NEW: reply of GET /api/deployments.
export interface DeploymentsData {
    range_seconds: number;
    truncated: boolean; // true when the API had more deploys than it scores (it keeps the newest)
    thresholds: { alarm: number; min_window_spans: number };
    deploys: Deployment[];
    query_ms: number;
}

// Reads the API's { error } message when there is one, otherwise the HTTP status.
async function failure(res: Response): Promise<Error> {
    let msg = `HTTP ${res.status}`;
    try {
        const body = (await res.json()) as { error?: string };
        if (body.error) msg = body.error;
    } catch {
        // body was not JSON, keep the HTTP status
    }
    return new Error(msg);
}

export async function fetchTrace(id: string, signal?: AbortSignal): Promise<Trace> {
    const res = await fetch(`/api/traces/${encodeURIComponent(id)}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as Trace;
}

export async function searchTraces(q: SearchQuery, signal?: AbortSignal): Promise<SearchResult> {
    const params = new URLSearchParams({ range: q.range, limit: String(q.limit), offset: String(q.offset) });
    if (q.service.trim() !== "") params.set("service", q.service.trim());
    if (q.errorOnly) params.set("error", "1");
    if (q.minMs.trim() !== "") params.set("min_ms", q.minMs.trim());
    const res = await fetch(`/api/traces?${params.toString()}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as SearchResult;
}

export async function fetchOverview(range: string, signal?: AbortSignal): Promise<Overview> {
    const res = await fetch(`/api/overview?range=${encodeURIComponent(range)}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as Overview;
}

export async function fetchServices(range: string, signal?: AbortSignal): Promise<ServicesData> {
    const res = await fetch(`/api/services?range=${encodeURIComponent(range)}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as ServicesData;
}

// Same pattern as fetchServices. The abort signal cancels the request when the range changes.
export async function fetchDependencies(range: string, signal?: AbortSignal): Promise<DependenciesData> {
    const res = await fetch(`/api/dependencies?range=${encodeURIComponent(range)}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as DependenciesData;
}

// NEW: same pattern again, for the deploy list.
export async function fetchDeployments(range: string, signal?: AbortSignal): Promise<DeploymentsData> {
    const res = await fetch(`/api/deployments?range=${encodeURIComponent(range)}`, { signal });
    if (!res.ok) throw await failure(res);
    return (await res.json()) as DeploymentsData;
}