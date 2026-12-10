import { createServer, type ServerResponse } from "node:http";
import { query } from "./clickhouse";
import { getOverview, toSummary } from "./overview";
import { buildSearchSql, parseSearch, type TraceSummaryRaw } from "./search";
import { getServices } from "./services";
import { getDependencies } from "./dependencies";
import { getDeployments } from "./deployments"; // NEW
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

// Writes a JSON reply with a status code.
function send(res: ServerResponse, status: number, body: unknown) {
    res.writeHead(status, {
        "Content-Type": "application/json",
        // Local dev only: lets a page on another port call this API.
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

        if (url.pathname === "/api/overview") {
            // parseSearch also checks the range. Other filters in the URL are accepted but ignored here.
            const parsed = parseSearch(url);
            if (!parsed.ok) return send(res, 400, { error: parsed.error });
            return send(res, 200, await getOverview(parsed.value.rangeSeconds));
        }

        if (url.pathname === "/api/services") {
            // Same range check as overview; only the range is used.
            const parsed = parseSearch(url);
            if (!parsed.ok) return send(res, 400, { error: parsed.error });
            return send(res, 200, await getServices(parsed.value.rangeSeconds));
        }

        // Service-to-service call edges, same range check as services.
        if (url.pathname === "/api/dependencies") {
            const parsed = parseSearch(url);
            if (!parsed.ok) return send(res, 400, { error: parsed.error });
            return send(res, 200, await getDependencies(parsed.value.rangeSeconds));
        }

        // NEW: deploys found in the data (a service starts sending a new service.version), each with a before/after error score.
        if (url.pathname === "/api/deployments") {
            const parsed = parseSearch(url);
            if (!parsed.ok) return send(res, 400, { error: parsed.error });
            return send(res, 200, await getDeployments(parsed.value.rangeSeconds));
        }

        if (url.pathname === "/api/traces") {
            const parsed = parseSearch(url);
            if (!parsed.ok) return send(res, 400, { error: parsed.error });
            const p = parsed.value;
            const { sql, params } = buildSearchSql(p);
            const rows = await query<TraceSummaryRaw>(sql, params);
            const hasMore = rows.length > p.limit; // we asked for limit + 1
            return send(res, 200, {
                limit: p.limit,
                offset: p.offset,
                has_more: hasMore,
                traces: rows.slice(0, p.limit).map(toSummary),
            });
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