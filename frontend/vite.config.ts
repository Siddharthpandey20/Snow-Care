import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import type { OutputChunk } from "rollup";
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

      // CORE: what the page needs to open with no signal - the entry chunk and the operations page with
      // everything they import statically, their CSS, the interface fonts and the shell. Installed first,
      // so a phone is usable offline soon after a link is opened on a slow connection. The map library,
      // charts, report and comparison views, bundled scenario and images follow in the background.
      const chunks = Object.values(bundle).filter((c): c is OutputChunk => c.type === "chunk");
      const roots = chunks.filter((c) => c.isEntry || c.moduleIds.some((id) => /\/src\/Operations\.tsx$/.test(id)));
      if (roots.length !== 2) this.error(`service worker: expected the entry and Operations chunks, found ${roots.length}`);
      const core = new Set<string>(["/", "/index.html", "/favicon.svg", "/manifest.webmanifest"]);
      const visit = (name: string) => {
        if (core.has("/" + name)) return;
        core.add("/" + name);
        const c = bundle[name];
        if (c?.type !== "chunk") return;
        c.imports.forEach(visit);
        c.viteMetadata?.importedCss.forEach((css) => core.add("/" + css));
      };
      roots.forEach((c) => visit(c.fileName));
      for (const f of files) if (f.endsWith(".woff2")) core.add(f);
      const CORE = files.filter((f) => core.has(f));
      const REST = files.filter((f) => !core.has(f));
      if (CORE.some((f) => /maplibre|charts/.test(f))) this.error("service worker: the map or chart library leaked into the core precache");

      const version = createHash("sha256").update(files.join("\n")).digest("hex").slice(0, 12);
      const source = readFileSync(join(__dirname, "pwa", "sw.js"), "utf8")
        .replace("__VERSION__", version)
        .replace("__CORE__", JSON.stringify(CORE, null, 2))
        .replace("__REST__", JSON.stringify(REST, null, 2));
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
