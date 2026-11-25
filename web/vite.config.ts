import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
    plugins: [react()],
    server: {
        host: "127.0.0.1",
        port: 5173,
        // Browser calls /api/... on 5173, Vite forwards it to the API on 4320 (no CORS needed in dev).
        proxy: { "/api": "http://127.0.0.1:4320" },
    },
});