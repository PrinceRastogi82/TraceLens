export interface SpanRaw {
    span_id: string;
    parent_span_id: string;
    service: string;
    name: string;
    start_ns: string; // unix nanoseconds as string (too big for a JS number)
    dur_ns: string;
    status_code: number;
    status_message: string;
    attributes: Record<string, string>;
}

export interface SpanOut {
    span_id: string;
    parent_span_id: string;
    service: string;
    name: string;
    depth: number;
    offset_ns: number; // start relative to trace start
    duration_ns: number;
    status_code: number;
    status_message: string;
    attributes: Record<string, string>;
    orphan: boolean; // has a parent id, but that parent is not stored
}

export interface TraceOut {
    span_count: number;
    start_ns: string;
    duration_ns: number;
    orphan_count: number;
    spans: SpanOut[];
}

function byStart(a: SpanRaw, b: SpanRaw): number {
    const x = BigInt(a.start_ns);
    const y = BigInt(b.start_ns);
    return x < y ? -1 : x > y ? 1 : 0;
}

export function buildTrace(rows: SpanRaw[]): TraceOut {
    const ids = new Set(rows.map((r) => r.span_id));
    const children = new Map<string, SpanRaw[]>();
    const roots: SpanRaw[] = [];
    const orphanIds = new Set<string>();

    for (const r of rows) {
        const hasParent = r.parent_span_id !== "";
        if (hasParent && ids.has(r.parent_span_id)) {
            const list = children.get(r.parent_span_id) ?? [];
            list.push(r);
            children.set(r.parent_span_id, list);
        } else {
            roots.push(r);
            if (hasParent) orphanIds.add(r.span_id);
        }
    }
    roots.sort(byStart);
    for (const list of children.values()) list.sort(byStart);

    let traceStart = BigInt(rows[0].start_ns);
    let traceEnd = traceStart;
    for (const r of rows) {
        const s = BigInt(r.start_ns);
        const e = s + BigInt(r.dur_ns);
        if (s < traceStart) traceStart = s;
        if (e > traceEnd) traceEnd = e;
    }

    const out: SpanOut[] = [];
    const visited = new Set<string>();
    const emit = (r: SpanRaw, depth: number) => ({
        span_id: r.span_id,
        parent_span_id: r.parent_span_id,
        service: r.service,
        name: r.name,
        depth,
        offset_ns: Number(BigInt(r.start_ns) - traceStart),
        duration_ns: Number(r.dur_ns),
        status_code: r.status_code,
        status_message: r.status_message,
        attributes: r.attributes,
        orphan: orphanIds.has(r.span_id),
    });

    // Iterative depth-first walk (no recursion, so a very deep trace cannot overflow the stack).
    const stack: { span: SpanRaw; depth: number }[] = [];
    const walk = (start: SpanRaw[]) => {
        for (let i = start.length - 1; i >= 0; i--) stack.push({ span: start[i], depth: 0 });
        while (stack.length > 0) {
            const { span, depth } = stack.pop()!;
            if (visited.has(span.span_id)) continue;
            visited.add(span.span_id);
            out.push(emit(span, depth));
            const kids = children.get(span.span_id) ?? [];
            for (let i = kids.length - 1; i >= 0; i--) stack.push({ span: kids[i], depth: depth + 1 });
        }
    };
    walk(roots);

    // Spans not reached (for example a parent cycle in bad data) are still returned, as roots.
    const missed = rows.filter((r) => !visited.has(r.span_id)).sort(byStart);
    if (missed.length > 0) {
        for (const r of missed) orphanIds.add(r.span_id);
        walk(missed);
    }

    return {
        span_count: out.length,
        start_ns: traceStart.toString(),
        duration_ns: Number(traceEnd - traceStart),
        orphan_count: orphanIds.size,
        spans: out,
    };
}