import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// Shared port shift so multiple full stacks can run at once (see scripts/dev.ts).
// Backend applies the same offset to its 3001 base, so the proxy target tracks it.
const PORT_OFFSET = Number(process.env.LVTT_PORT_OFFSET ?? 0);
const BACKEND = process.env.BACKEND_URL ?? `http://localhost:${3001 + PORT_OFFSET}`;

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  build: {
    sourcemap: true,
    // ONE chunk, always. This is a virtual tabletop a known group opens once and then uses for a
    // four-hour session, so code splitting optimizes the wrong variable: it trades a marginally
    // faster first load for an unpredictable mid-encounter stall, and a stall during someone's
    // turn is the worst place in the app to spend a hundred milliseconds. `/assets/*` is served
    // `immutable` with a one-year TTL behind a loading screen that already exists, so a bigger
    // single bundle is paid once per player per deploy and never again.
    //
    // The chunks this is folding in are NOT ours — our own source has no dynamic `import()`
    // (pinned by `frontend/src/noDynamicImport.pin.test.ts`). Most of them come from *inside*
    // pixi.js v8, which splits its own WebGL/WebGPU/Canvas renderer backends. We can't edit their
    // source, so we override the chunking here.
    //
    // `manualChunks` rather than `inlineDynamicImports`, but not because the latter is broken —
    // both build cleanly and emit a byte-identical bundle (same content hash). Rollup's
    // restriction on `inlineDynamicImports` is a single *input*, not "more than one chunk", and
    // this build has exactly one input (`index.html`). The tiebreak is failure mode: adding a
    // second entry (a service worker, a second page) makes `inlineDynamicImports` a hard build
    // error, whereas a constant-returning `manualChunks` just keeps collapsing what it can.
    rollupOptions: {
      output: { manualChunks: () => "app" },
    },
    // The single bundle is deliberately over Rollup's default 500KB advisory, and the advice it
    // prints ("consider dynamic import()") is precisely what we've decided against. Raise the
    // bar so the warning stays meaningful rather than becoming noise we learn to scroll past.
    chunkSizeWarningLimit: 4000,
  },
  server: {
    port: 5173 + PORT_OFFSET,
    proxy: {
      // REST + websocket both proxied to the backend in dev so the frontend
      // talks to one origin (no CORS gymnastics, ws upgrade just works).
      "/api": { target: BACKEND, changeOrigin: true },
      "/ws": { target: BACKEND, ws: true, changeOrigin: true },
    },
  },
});
