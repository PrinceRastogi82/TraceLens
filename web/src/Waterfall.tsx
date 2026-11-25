import { useState } from "react";
import type { Span, Trace } from "./api";

function ms(ns: number): string {
    return `${(ns / 1e6).toFixed(ns < 1e7 ? 2 : 1)} ms`;
}

export function Waterfall({ trace }: { trace: Trace }) {
    const [selected, setSelected] = useState<string | null>(null);
    const total = Math.max(trace.duration_ns, 1); // avoid divide by zero

    return (
        <div>
            <p className="muted">
                {trace.span_count} spans, {ms(trace.duration_ns)} total
                {trace.orphan_count > 0 && `, ${trace.orphan_count} orphan (parent not stored)`}
                {trace.truncated && ", TRUNCATED at 10,000 spans"}
            </p>
            {trace.spans.map((s: Span) => {
                const left = (s.offset_ns / total) * 100;
                const width = Math.max((s.duration_ns / total) * 100, 0.3); // keep tiny spans visible
                const isErr = s.status_code === 2;
                return (
                    <div key={s.span_id}>
                        <div className="row" onClick={() => setSelected(selected === s.span_id ? null : s.span_id)}>
                            <div className="label" style={{ paddingLeft: s.depth * 14 }} title={`${s.service}: ${s.name}`}>
                                <span className="muted">{s.service} </span>
                                {s.name}
                                {s.orphan && <span className="muted"> (orphan)</span>}
                            </div>
                            <div className="track">
                                <div
                                    className={isErr ? "bar err" : "bar"}
                                    style={{ left: `${left}%`, width: `${Math.min(width, 100 - left)}%` }}
                                />
                            </div>
                            <div className="muted" style={{ width: 80, textAlign: "right" }}>{ms(s.duration_ns)}</div>
                        </div>
                        {selected === s.span_id && (
                            <div className="detail">
                                <div>status_code: {s.status_code}{s.status_message && ` (${s.status_message})`}</div>
                                <div>span_id: {s.span_id}</div>
                                <div>parent_span_id: {s.parent_span_id || "(root)"}</div>
                                {Object.entries(s.attributes).map(([k, v]) => (
                                    <div key={k}>{k}: {v}</div>
                                ))}
                            </div>
                        )}
                    </div>
                );
            })}
        </div>
    );
}