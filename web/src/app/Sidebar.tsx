import { NavLink } from "react-router-dom";
import { StatusBadge, type Status } from "../components/StatusBadge";
import type { Theme } from "../hooks/useTheme";

interface NavItem {
    to: string;
    label: string;
    status: Status;
    end?: boolean;
}

// The badge on each item is typed by hand. Change it here when a feature's real state changes.
const ITEMS: NavItem[] = [
    { to: "/", label: "Overview", status: "partial", end: true },
    { to: "/traces", label: "Traces", status: "implemented" },
    { to: "/services", label: "Services", status: "partial" },
    // CHANGED: was "unavailable". The page works, but only synthetic deploy data has been tested (the real demo has no deploys).
    { to: "/deployments", label: "Deployments", status: "partial" },
    { to: "/regressions", label: "Regressions", status: "planned" },
    { to: "/root-cause", label: "Root cause", status: "planned" },
];

export function Sidebar({ theme, onToggleTheme }: { theme: Theme; onToggleTheme: () => void }) {
    return (
        <aside className="flex flex-col border-b border-line bg-panel md:sticky md:top-0 md:h-screen md:w-56 md:flex-none md:border-b-0 md:border-r">
            <div className="px-4 py-3 text-base font-semibold">TraceLens</div>
            <nav className="flex gap-1 overflow-x-auto px-2 pb-2 md:flex-1 md:flex-col md:overflow-visible">
                {ITEMS.map((item) => (
                    <NavLink
                        key={item.to}
                        to={item.to}
                        end={item.end}
                        className={({ isActive }) =>
                            `flex items-center justify-between gap-2 whitespace-nowrap rounded px-3 py-1.5 ${isActive ? "bg-app text-fg" : "text-muted hover:bg-app hover:text-fg"
                            }`
                        }
                    >
                        <span>{item.label}</span>
                        <StatusBadge status={item.status} />
                    </NavLink>
                ))}
            </nav>
            <div className="hidden border-t border-line p-3 md:block">
                <button
                    onClick={onToggleTheme}
                    className="w-full cursor-pointer rounded border border-line px-3 py-1.5 text-muted hover:text-fg"
                >
                    Theme: {theme}
                </button>
            </div>
        </aside>
    );
}