import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { defineConfig, type Plugin } from "vite";

const API = {
  "/api": "http://localhost:8000",
  "/health": "http://localhost:8000",
};

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : [p];
  });
}

/**
 * Emits dist/sw.js with the exact list of files to precache (the app shell,
 * hashed bundles, icons and the bundled primary scenario). No runtime dependency.
 */
function serviceWorker(): Plugin {
  return {
    name: "snowcare-service-worker",
    apply: "build",
    generateBundle(_opts, bundle) {
      const publicDir = join(__dirname, "public");
      const fromPublic = walk(publicDir).map((p) => "/" + relative(publicDir, p).split("\\").join("/"));
      const built = Object.keys(bundle).map((f) => "/" + f);
      // Precache only the font subsets the interface uses (Latin, Devanagari); others still load online on demand.
      const files = [...new Set(["/", "/index.html", ...built, ...fromPublic])]
        .filter((f) => !f.endsWith(".map") && !f.endsWith(".woff") && !/-(cyrillic|cyrillic-ext|greek|greek-ext|vietnamese|latin-ext)-/.test(f))
        .sort();
      const version = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(join(__dirname, "pwa", "sw.js"), "utf8")
        .replace("__VERSION__", version)
        .replace("__PRECACHE__", JSON.stringify(files, null, 2));
      this.emitFile({ type: "asset", fileName: "sw.js", source });
    },
  };
}

export default defineConfig({
  plugins: [react(), tailwindcss(), serviceWorker()],
  server: { proxy: API },
  preview: { proxy: API },
  build: {
    chunkSizeWarningLimit: 1100,
    rollupOptions: {
      output: {
        // Vendor chunks change rarely, so an app update does not re-download the map library on field devices.
        manualChunks(id: string) {
          if (!id.includes("node_modules")) return undefined;
          if (id.includes("maplibre-gl")) return "maplibre";
          if (/node_modules\/(react|react-dom|scheduler)\//.test(id)) return "react";
          if (/node_modules\/(recharts|d3-|victory-vendor|decimal\.js|eventemitter3|lodash|react-smooth|recharts-scale|tiny-invariant|clsx|immer|reselect|@reduxjs|react-redux|redux|use-sync-external-store|es-toolkit)/.test(id)) return "charts";
          return undefined;
        },
      },
    },
  },
});
