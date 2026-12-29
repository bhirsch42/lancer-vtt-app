/**
 * `symbolicate.ts` — turn a minified browser stack into original source positions, using the
 * sourcemaps already sitting next to the built bundle.
 *
 * ── WHY THIS RUNS AT CAPTURE TIME, ON THE SERVER ──
 *
 * Both halves of that are load-bearing, and neither is the obvious choice.
 *
 * **On the server, not the client.** Resolving a frame needs the bundle's sourcemap, which is
 * 15 MB for this app. Shipping that to a browser so it can pretty-print its own crash would
 * cost more than the crash did. The server already has the file on local disk.
 *
 * **At capture time, not at review time.** This is the one that would quietly ruin the
 * feature. `scripts/deploy.sh` rsyncs `frontend/dist/` with `--delete`, and vite content-hashes
 * bundle names — so the moment a new build ships, the *previous* build's `.map` is gone from
 * the box forever. An error stored as a raw stack and symbolicated later would be readable
 * only until the next deploy, which on this project can be the same evening. Resolving while
 * the matching map is still on disk makes the log durable: `client-errors.jsonl` holds real
 * file/line/function names that stay meaningful across any number of deploys.
 *
 * ── WHEN IT CAN'T RESOLVE ──
 *
 * Every failure degrades to "keep the raw frame" and never throws. A missing map (dev mode, a
 * frame from a browser extension, a bundle already replaced by a deploy that beat the flush)
 * is normal, not exceptional — the report is still worth storing unsymbolicated.
 */
import { join, resolve, sep } from "node:path";
import { parseUrl } from "@lancer-vtt/shared";
import { TraceMap, originalPositionFor } from "@jridgewell/trace-mapping";
import type { StackFrame } from "./stackFrames";
import { parseStack } from "./stackFrames";

/** A frame after mapping. The raw fields are always preserved beside the resolved ones. */
export type SymbolicatedFrame = StackFrame & {
  /** The original source path from the sourcemap (e.g. `src/routes/home/PlayerHome.tsx`). */
  source?: string;
  /** 1-based line in the original source. */
  sourceLine?: number;
  /** 0-based column in the original source, as sourcemaps define it. */
  sourceColumn?: number;
  /** The original function name, when the map carried one (often absent — maps name sparsely). */
  sourceFn?: string;
};

/**
 * How many parsed `TraceMap`s to hold. A 15 MB map is not cheap to parse *or* to keep, and in
 * practice a running server sees exactly one bundle hash — plus, briefly, the previous one
 * while stragglers flush their queues after a deploy. Four is slack for that, not a guess at
 * a working set.
 */
const MAP_CACHE_CAP = 4;

/**
 * Parsed maps by absolute `.map` path. `undefined` is a **cached negative** — a map we already
 * looked for and didn't find. Without it, a crash loop in dev (where there is no `dist/` at
 * all) would re-stat a missing file once per frame per report.
 */
const mapCache = new Map<string, TraceMap | undefined>();

/** Test seam: drop the cache so a test can rewrite a map file and see the change. */
export function clearSourcemapCache(): void {
  mapCache.clear();
}

/**
 * Resolve the directory holding the built frontend, mirroring `resolveWorldDir`'s
 * module-relative discipline (`backend/src/boot.ts`) — the location is a property of where the
 * server is *installed*, not of where someone launched it from.
 *
 * Two layouts, because the server runs in two:
 *   - **deployed**: `scripts/deploy.sh` ships `build/server.js` to `/srv/lancer-vtt/server.js`
 *     and `frontend/dist/` to `/srv/lancer-vtt/dist/` — so `dist/` is a sibling of the module.
 *   - **repo**: the module is `backend/src/`, and the build output is `frontend/dist/`.
 *
 * Both are returned; the caller tries them in order. Cheaper than probing the filesystem at
 * boot for a directory that may legitimately not exist yet.
 */
export function candidateDistDirs(moduleDir: string): string[] {
  return [join(moduleDir, "dist"), join(moduleDir, "..", "..", "frontend", "dist")];
}

/**
 * Map a frame's script URL to the `.map` file on disk, or `undefined` if it isn't ours.
 *
 * **This is a path-traversal boundary**: the URL comes from an unauthenticated POST body, so a
 * frame claiming `/assets/../../../../etc/passwd.js` must not be able to steer a read. We take
 * only the URL's pathname, join it under the dist dir, `resolve()` the result, and require it
 * to still be inside — the standard containment check, done after normalization rather than by
 * pattern-matching the input.
 */
export function mapPathForUrl(url: string, distDir: string): string | undefined {
  const parsed = parseUrl(url);
  let pathname: string;
  if (parsed.ok) {
    pathname = parsed.value.pathname;
  } else {
    // Not an absolute URL — a bare path (`/assets/x.js`) is still usable; anything else isn't.
    if (!url.startsWith("/")) return undefined;
    pathname = url;
  }
  if (!pathname.endsWith(".js")) return undefined;
  const base = resolve(distDir);
  const candidate = resolve(join(base, pathname + ".map"));
  if (candidate !== base && !candidate.startsWith(base + sep)) return undefined;
  return candidate;
}

/** Load + parse a `.map`, memoized (including the negative). Never throws. */
async function loadTraceMap(mapPath: string): Promise<TraceMap | undefined> {
  if (mapCache.has(mapPath)) return mapCache.get(mapPath);
  let parsed: TraceMap | undefined;
  try {
    const file = Bun.file(mapPath);
    if (await file.exists()) parsed = new TraceMap(await file.text());
  } catch {
    // A truncated/corrupt map is a missing map as far as this feature is concerned.
    parsed = undefined;
  }
  if (mapCache.size >= MAP_CACHE_CAP) {
    const oldest = mapCache.keys().next();
    if (!oldest.done) mapCache.delete(oldest.value);
  }
  mapCache.set(mapPath, parsed);
  return parsed;
}

/**
 * Symbolicate one stack string against the maps under `distDirs`.
 *
 * Returns the frames with original positions filled in wherever a map resolved. The caller
 * stores these *instead of* re-deriving them later — see this file's header for why later is
 * too late.
 */
export async function symbolicateStack(stack: string, distDirs: string[]): Promise<SymbolicatedFrame[]> {
  const frames = parseStack(stack);
  const out: SymbolicatedFrame[] = [];
  for (const frame of frames) {
    out.push(await symbolicateFrame(frame, distDirs));
  }
  return out;
}

async function symbolicateFrame(frame: StackFrame, distDirs: string[]): Promise<SymbolicatedFrame> {
  if (frame.url === undefined || frame.line === undefined || frame.column === undefined) return frame;
  for (const distDir of distDirs) {
    const mapPath = mapPathForUrl(frame.url, distDir);
    if (mapPath === undefined) continue;
    const traceMap = await loadTraceMap(mapPath);
    if (traceMap === undefined) continue;
    // Engines report a 1-based column; sourcemaps are 0-based. Getting this wrong doesn't
    // fail loudly — it silently returns the frame one character to the left, which is exactly
    // the kind of off-by-one that survives review and then misattributes a bug.
    const pos = originalPositionFor(traceMap, { line: frame.line, column: frame.column - 1 });
    if (pos.source === null || pos.line === null) continue;
    return {
      ...frame,
      source: pos.source,
      sourceLine: pos.line,
      sourceColumn: pos.column ?? undefined,
      sourceFn: pos.name ?? undefined,
    };
  }
  return frame;
}
