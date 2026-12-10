import { Route, Routes } from "react-router-dom";
import { Deployments } from "../pages/Deployments"; // NEW
import { Overview } from "../pages/Overview";
import { Placeholder } from "../pages/Placeholder";
import { Services } from "../pages/Services";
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
                <Route path="services" element={<Services />} />
                {/* NEW: was a placeholder. The list comes from GET /api/deployments. */}
                <Route path="deployments" element={<Deployments />} />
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