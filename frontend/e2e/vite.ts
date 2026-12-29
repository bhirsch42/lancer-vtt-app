/**
 * Build + locate the production frontend bundle for the E2E harness.
 *
 * We serve the **built** SPA from the *same* Bun/Hono server that hosts `/api` +
 * `/ws/*` (see `harness.ts`), so the whole app runs on one origin — the most
 * production-faithful arrangement, and crucially with no dev-proxy in front of the
 * websockets (Vite's `http-proxy` does not forward Bun's ws upgrade handshake
 * cleanly, which a single-origin static serve sidesteps entirely).
 *
 * `bun run build` is fast (~2s) and idempotent; we run it once per process unless
 * `E2E_SKIP_BUILD=1` (a dev knob for iterating on an already-built bundle).
 */
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

const here = dirname(fileURLToPath(import.meta.url));
export const frontendRoot = resolve(here, "..");
export const distDir = resolve(frontendRoot, "dist");

let built = false;

/** Ensure `frontend/dist` exists, building it once per process. */
export async function ensureBuilt(): Promise<string> {
  if (built) return distDir;
  if (process.env.E2E_SKIP_BUILD === "1" && existsSync(resolve(distDir, "index.html"))) {
    built = true;
    return distDir;
  }
  const proc = Bun.spawn(["bun", "run", "build"], {
    cwd: frontendRoot,
    stdout: "pipe",
    stderr: "pipe",
  });
  const code = await proc.exited;
  if (code !== 0) {
    const err = await new Response(proc.stderr).text();
    throw new Error(`vite build failed (exit ${code}):\n${err}`);
  }
  if (!existsSync(resolve(distDir, "index.html"))) {
    throw new Error(`vite build produced no index.html in ${distDir}`);
  }
  built = true;
  return distDir;
}
