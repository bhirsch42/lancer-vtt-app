/**
 * Boot-time invariants for the server.
 *
 * Pure, testable functions pulled out of `index.ts`: the credential check throws
 * (fail-to-boot), the zero-player check returns a warning string (warn but boot).
 * `index.ts` wires them into its top-level boot; the unit tests drive them directly
 * without spawning the whole server.
 */
import { isAbsolute, join, resolve } from "node:path";
import { parseUrl } from "@lancer-vtt/shared";
import type { ActorRole } from "@lancer-vtt/domain";

/**
 * **Resolve the world folder the server boots from.** The server *always* runs against a
 * durable world folder — there is no in-memory-singletons fallback for an unset `LVTT_WORLD`.
 *
 * - `LVTT_WORLD` set (non-blank) → that path, made absolute. A relative `LVTT_WORLD` is
 *   resolved against the cwd (operator-supplied, so cwd is the right base for it).
 * - `LVTT_WORLD` unset/blank → the default `<repo-root>/world`, resolved from the **server
 *   module location** (`moduleDir`, i.e. `import.meta.dir` of `index.ts` = `backend/src/`),
 *   **not** `process.cwd()`: the default is relative to the server's installed location, so
 *   it lands on the same `<root>/world` regardless of where the process was launched.
 *   `backend/src/` → up two → repo root → `world`, matching the gitignored `/world/`
 *   convention.
 *
 * Pure + parameterized on `moduleDir` so it's unit-testable without touching the real fs.
 * The caller (`index.ts`) is responsible for `mkdir`-ing the result before boot.
 *
 * @param rawWorld  the raw `LVTT_WORLD` env value (`undefined` when unset).
 * @param moduleDir the server module's directory (`import.meta.dir` from `index.ts`).
 * @returns an absolute path to the world folder.
 */
export function resolveWorldDir(rawWorld: string | undefined, moduleDir: string): string {
  const explicit = rawWorld?.trim();
  if (explicit !== undefined && explicit !== "") {
    return isAbsolute(explicit) ? explicit : resolve(explicit);
  }
  // backend/src/ → up two → repo root → world.
  return join(moduleDir, "..", "..", "world");
}

/**
 * **Boot requires a GM credential.** Identity is *always* a verified token, and the GM is
 * the actor that bootstraps the world's `gm` slot via the host key. A server with no GM
 * credential can never admit anyone — it would boot into a permanent deadlock — so we make
 * that a hard, descriptive fail-to-boot.
 *
 * `LVTT_HOST_KEY` (passed as `rawHostKey`) defaults to `"gm"` for local dev when unset,
 * so the bare memory-mode dev server and a fresh world both boot (the default key lets
 * the GM in and bootstraps a `gm` slot). The *only* way to fail is to explicitly blank
 * the credential (`LVTT_HOST_KEY=""` / whitespace) — the operator saying "no GM", which
 * is exactly the deadlock we refuse.
 *
 * @returns the resolved (non-empty, trimmed) host key.
 * @throws  a descriptive Error when the credential is present-but-blank.
 */
export function resolveHostKey(rawHostKey: string | undefined): string {
  const hostKey = rawHostKey === undefined ? "gm" : rawHostKey.trim();
  if (hostKey === "") {
    throw new Error(
      "lancer-vtt: refusing to boot without a GM credential — LVTT_HOST_KEY is set but empty. " +
        "A server with no GM host key can never admit a GM to bootstrap slots, so no one could ever join (Decision 0016). " +
        'Unset LVTT_HOST_KEY to use the default dev key "gm", or set it to a non-empty operator key.',
    );
  }
  return hostKey;
}

/**
 * **Allowed-origin policy for ws upgrades** — closes cross-site WebSocket hijacking. A
 * browser always stamps an `Origin` header on a ws handshake, so a foreign-origin upgrade
 * is the CSWSH attack surface; we reject it at upgrade. Pure + parameterized on the raw env
 * so it's unit-testable.
 *
 * - **No `Origin` header** (`undefined`/empty) → **allowed**. Non-browser clients (the
 *   `lvtt` CLI, server-to-server, the test/`Bun` `WebSocket`) send none, and they carry
 *   no ambient browser credentials, so they aren't a CSWSH vector. Browsers always send
 *   one, so the guard still covers every browser request.
 * - **`LVTT_ALLOWED_ORIGINS` set** (comma-separated) → allow only an exact match in that
 *   list (the production allowlist — e.g. `https://play.example`).
 * - **`LVTT_ALLOWED_ORIGINS` unset** (local dev / tests) → allow **loopback** origins
 *   only (`localhost` / `127.0.0.1` / `::1`, any port), so the Vite dev server
 *   (`http://localhost:5173`) and the e2e harness keep working without configuration.
 *
 * @param origin     the request's `Origin` header (`undefined` when absent).
 * @param rawAllowed the raw `LVTT_ALLOWED_ORIGINS` env value (`undefined` when unset).
 */
export function isAllowedWsOrigin(origin: string | undefined, rawAllowed: string | undefined): boolean {
  if (origin === undefined || origin === "") return true; // non-browser client; no CSWSH risk
  const allowed = (rawAllowed ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter((s) => s !== "");
  if (allowed.length > 0) return allowed.includes(origin);
  // Dev default (no allowlist configured): permit loopback origins only.
  const parsed = parseUrl(origin);
  if (!parsed.ok) return false; // unparseable Origin — reject
  const hostname = parsed.value.hostname;
  return hostname === "localhost" || hostname === "127.0.0.1" || hostname === "::1" || hostname === "[::1]";
}

/**
 * **The sidecarless-boot backstop.** A real server process that boots a world contributing
 * **zero accepted sidecar overlay entries** is refused with a loud, hard fail-to-boot — we
 * only run sessions in which we intend to load sidecars, so a content-less world is a
 * mistake to surface, not a valid state to tolerate silently.
 *
 * **Predicate: the accepted overlay-ENTRY count, never `sidecarFiles().length`/dir
 * presence.** A sidecar dir can be present, non-empty, and even parse "successfully" while
 * every one of its entries fails the per-entry schema gate — that pack still serves its raw
 * bytes over the sidecar channel, so a byte/file-count check would wrongly call it content.
 * Only `WorldRooms.sidecarAcceptedEntryCount` — the additive count of entries that actually
 * survived `parseSidecar`'s per-entry gate across every sidecar that itself survived the
 * pack-level gate — tells the truth. This function is deliberately blind to *why* the count
 * is zero (no `sidecars/` dir at all, an empty one, only junk/manifest-less dirs, or every
 * entry across every present sidecar rejected) — all four collapse to the same "zero real
 * content" fact and the same fix, so the message below names the dir and enumerates the
 * possible causes rather than trying to disambiguate them.
 *
 * **Escape hatch: `LVTT_ALLOW_SIDECARLESS=1`** (any non-blank value) suppresses the exit for
 * a deliberately content-less boot — a throwaway proof/seed-harness world, or an
 * operator's explicit choice. Default is strict everywhere: prod, dev, CI. Fresh-world
 * bootstrapping survives strict mode without needing the flag because
 * `syncCoreRulebookSidecar` seeds the default dev world *before* `WorldRooms.boot` runs
 * (`index.ts`).
 *
 * @param worldDir            the resolved world folder ({@link resolveWorldDir}'s output) — named in the message so an operator knows exactly which world came up empty.
 * @param acceptedEntryCount  `WorldRooms.sidecarAcceptedEntryCount` from the just-completed boot.
 * @param rawAllowSidecarless the raw `LVTT_ALLOW_SIDECARLESS` env value (`undefined` when unset).
 * @returns a descriptive error message to `console.error` + exit non-zero on, or `null` to boot normally.
 */
export function sidecarlessBootError(
  worldDir: string,
  acceptedEntryCount: number,
  rawAllowSidecarless: string | undefined,
): string | null {
  if (acceptedEntryCount > 0) return null; // real content loaded — boot normally
  if (rawAllowSidecarless !== undefined && rawAllowSidecarless.trim() !== "") return null; // deliberate opt-out
  return (
    `lancer-vtt: refusing to boot — world "${worldDir}" contributed zero sidecar overlay entries. ` +
    'This means one of: no "sidecars/" directory exists, it exists but is empty (or holds only ' +
    "manifest-less junk dirs), or every entry across every sidecar present failed schema validation. " +
    "A server with no real sidecar content would silently strand players on stale/default rules " +
    "(the failure mode this check exists to catch loudly instead). Fix by either: " +
    `(1) placing a sidecar pack at "${worldDir}/sidecars/<name>/" (or, for a deployed box, ` +
    "shipping one via `scripts/deploy.sh` — see DEPLOY.md), or " +
    "(2) setting LVTT_ALLOW_SIDECARLESS=1 if this is a deliberate content-less boot " +
    "(a throwaway/test world that isn't meant to carry sidecar content)."
  );
}

/**
 * **Zero-player warning.** A world that has a GM credential but **no player slots** is valid
 * and boots — slots are defined over ws against a *running* server, so a hard fail here
 * would deadlock. Until the GM defines a player slot, the player login dropdown is empty
 * (the frontend filters `role === "player"`) and no player can join.
 *
 * @returns the loud warning string when no player slot exists, else `null` (boot quietly).
 */
export function noPlayerSlotsWarning(slots: Record<string, { role: ActorRole }>): string | null {
  const hasPlayer = Object.values(slots).some((s) => s.role === "player");
  if (hasPlayer) return null;
  return (
    "lancer-vtt: no players defined — players cannot join until you run `lvtt game define-slot` " +
    "(the player login dropdown is empty until then)."
  );
}
