import { Outlet } from "react-router-dom";
import { useTheme } from "../hooks/useTheme";
import { Sidebar } from "./Sidebar";

export function Layout() {
    const { theme, toggle } = useTheme();
    return (
        <div className="flex min-h-screen flex-col bg-app text-fg md:flex-row">
            <Sidebar theme={theme} onToggleTheme={toggle} />
            <main className="min-w-0 flex-1 p-4 md:p-6">
                <Outlet />
            </main>
        </div>
    );
}