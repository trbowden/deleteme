import { defineConfig } from "vite";
import react from "@vitejs/plugin-react-swc";
import path from "path";
import { readFileSync } from "fs";

const pkg = JSON.parse(readFileSync("./package.json", "utf-8"));

export default defineConfig(() => ({
  server: { host: "::", port: 8080 },
  define: { __APP_VERSION__: JSON.stringify(pkg.version) },
  plugins: [react()],
  resolve: { alias: { "@shared": path.resolve(__dirname, "./supabase/functions/_shared"), "@": path.resolve(__dirname, "./src") } },
  build: {
    rollupOptions: {
      output: {
        manualChunks: (id: string) =>
          id.includes("node_modules/@supabase") ? "supabase"
          : id.includes("node_modules/@radix-ui") ? "ui"
          : id.includes("node_modules/react") || id.includes("node_modules/scheduler") ? "react"
          : undefined,
      },
    },
  },
  test: { environment: "node", globals: true },
}));
