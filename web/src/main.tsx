import { StrictMode, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { fetchTrace, type Trace } from "./api";
import { Waterfall } from "./Waterfall";

function App() {
    const [id, setId] = useState("f2cdf5f2a07c46f595e2417dcb7f22d2");
    const [trace, setTrace] = useState<Trace | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(false);
    const abortRef = useRef<AbortController | null>(null);

    async function load() {
        abortRef.current?.abort(); // cancel an older request still in flight
        const ctrl = new AbortController();
        abortRef.current = ctrl;
        setLoading(true);
        setError(null);
        try {
            setTrace(await fetchTrace(id.trim(), ctrl.signal));
        } catch (e) {
            if (ctrl.signal.aborted) return;
            setTrace(null);
            setError(e instanceof Error ? e.message : "unknown error");
        } finally {
            if (!ctrl.signal.aborted) setLoading(false);
        }
    }

    return (
        <div>
            <h2>TraceLens</h2>
            <input value={id} onChange={(e) => setId(e.target.value)} placeholder="trace id (32 hex)" />{" "}
            <button onClick={load} disabled={loading}>{loading ? "Loading..." : "Load trace"}</button>
            {error && <p className="error">{error}</p>}
            {trace && <Waterfall trace={trace} />}
        </div>
    );
}

createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <App />
    </StrictMode>,
);