import { Route, Routes } from "react-router-dom";
import { Overview } from "../pages/Overview";
import { Placeholder } from "../pages/Placeholder";
import { TraceDetail } from "../pages/TraceDetail";
import { TraceExplorer } from "../pages/TraceExplorer";
import { Layout } from "./Layout";

export function App() {
    return (
        <Routes>
            <Route element={<Layout />}>
                <Route index element={<Overview />} />
                <Route path="traces" element={<TraceExplorer />} />
                <Route path="traces/:id" element={<TraceDetail />} />
                <Route
                    path="services"
                    element={
                        <Placeholder
                            title="Services"
                            status="planned"
                            needs={["New API endpoint GET /api/services (per-service counts, error rate, latency, call edges)"]}
                        />
                    }
                />
                <Route
                    path="deployments"
                    element={
                        <Placeholder
                            title="Deployments"
                            status="unavailable"
                            needs={[
                                "service.version is not stored today (mapSpan.ts keeps only service name): needs a new column, ALTER first",
                                "A deploy would be inferred from the first time a version appears, not a real deploy event",
                            ]}
                        />
                    }
                />
                <Route
                    path="regressions"
                    element={<Placeholder title="Regression analysis" status="planned" needs={["Phase 3: baseline vs post-deploy comparison"]} />}
                />
                <Route
                    path="root-cause"
                    element={<Placeholder title="Root cause analysis" status="planned" needs={["Phase 3: critical-path ranking, measured against injected faults"]} />}
                />
                <Route path="*" element={<Placeholder title="Page not found" status="unavailable" needs={["Use the sidebar"]} />} />
            </Route>
        </Routes>
    );
}