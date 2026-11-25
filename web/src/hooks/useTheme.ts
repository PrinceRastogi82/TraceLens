import { useEffect, useState } from "react";

export type Theme = "dark" | "light";

// index.html already set data-theme before React started, so read it from there.
function initialTheme(): Theme {
    return document.documentElement.dataset.theme === "light" ? "light" : "dark";
}

export function useTheme() {
    const [theme, setTheme] = useState<Theme>(initialTheme);

    useEffect(() => {
        document.documentElement.dataset.theme = theme;
        try {
            localStorage.setItem("tracelens-theme", theme);
        } catch {
            // storage can be blocked (private mode); the theme just won't be remembered
        }
    }, [theme]);

    const toggle = () => setTheme((t) => (t === "dark" ? "light" : "dark"));
    return { theme, toggle };
}