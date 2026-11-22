import { createServer } from "node:http";
import { query } from "./clickhouse";
import { buildTrace, type SpanRaw } from "./tree";

const PORT = Number(process.env.API_PORT ?? 4320);
const MAX_SPANS = 10_000; // guess, not measured: protects against a huge trace

const TRACE_SQL = `
SELECT span_id, parent_span_id, service, name,
       toString(toUnixTimestamp64Nano(start_time)) AS start_ns,
       toString(duration_ns) AS dur_ns,
       status_code, status_message, attributes
FROM spans
WHERE trace_id = {id:String}
ORDER BY start_time
LIMIT ${MAX_SPANS}`;

function send(res: import("node:http").ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
        "Content-Type": "application/json",
        // Local dev only: lets the Vite page (another port) call this API.
        "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify(body));
}

const server = createServer(async (req, res) => {
    try {
        const url = new URL(req.url ?? "/", "http://localhost");

        if (req.method !== "GET") return send(res, 405, { error: "method not allowed" });

        if (url.pathname === "/api/health") {
            await query("SELECT 1");
            return send(res, 200, { ok: true });
        }

        const match = url.pathname.match(/^\/api\/traces\/([^/]+)$/);
        if (match) {
            const id = match[1].toLowerCase();
            if (!/^[0-9a-f]{32}$/.test(id)) {
                return send(res, 400, { error: "trace id must be 32 hex characters" });
            }
            const rows = await query<SpanRaw>(TRACE_SQL, { id });
            if (rows.length === 0) return send(res, 404, { error: "trace not found" });
            return send(res, 200, {
                trace_id: id,
                truncated: rows.length === MAX_SPANS,
                ...buildTrace(rows),
            });
        }

        return send(res, 404, { error: "not found" });
    } catch (err) {
        console.error(err);
        return send(res, 503, { error: "backend error" });
    }
});

server.listen(PORT, () => console.log(`TraceLens API on http://localhost:${PORT}`));