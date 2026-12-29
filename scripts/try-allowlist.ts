// The try/catch allowlist — the registry `scripts/try-gate.ts` reads, in one importable module.
//
// WHY ITS OWN FILE: the same reason `scripts/proof-scripts.ts` and `scripts/e2e-flows.ts` exist.
// The runner does work at import time (it parses every source file in the repo), so nothing can
// import it just to read the registry. Splitting the data out lets the guard
// (`shared/src/tryAllowlist.pin.test.ts`) import the REAL object rather than regex-scraping the
// runner's source — the pin then fails on genuine registry drift, not on a formatting change.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT THIS REGISTRY IS
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// `CODE_STYLE.md`'s "`Result`, never `throw`, for an expected rejection" says an expected failure
// comes back on the `Result` channel, and that a throwing stdlib API is wrapped ONCE at the
// boundary rather than at every call site. **It does not ban `try`.** The 2026-08 try/catch audit
// (`projects/completed/try-catch-audit.md`) classified all 154 non-test blocks in the repo and
// found 74 of the surviving 94 to be legitimate boundary or blessed-`throw` handling. The
// convention this registry enforces is therefore not "no try/catch" — it is **every try/catch
// earns its place with a written reason.**
//
// So: one entry per non-test file that contains a `try`, holding one reason string per block in
// that file. The gate parses the repo, counts `TryStatement`s per file, and requires the count to
// equal the number of reasons. A new unjustified block fails the gate; so does a stale entry.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// HOW ENTRIES ARE KEYED, AND WHY IT IS NOT A LINE NUMBER
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// **Keyed on `file` → an ordered array of reasons; the array's LENGTH is the file's budget.**
//
// Line numbers were the obvious shape and were rejected on measured evidence. The audit's two
// verdict tables were written against `d7387bef` and `522098e9`; by the time the gate was built,
// essentially every row below an inserted import had moved — one hoist alone shifted 22 files
// across four packages. A line-keyed registry would have needed rewriting after every commit that
// touched a listed file, and the failure mode of a stale line number is silent: the entry still
// matches *a* block, just not the one it describes.
//
// A per-block marker comment (`// try-gate: <reason>`) was the other candidate. It keeps the
// reason at the site, which is genuinely better for a reader — but it means editing 94 files to
// land the gate, it puts the justification where a copy-paste carries it to a new site unexamined,
// and it makes the whole registry unreadable as one document. The audit's value is the *table*:
// 14 shared reasons (R1–R14) covering 74 of the rows, visible side by side.
//
// The count-per-file shape gives up per-block precision inside a multi-block file — a gate failure
// says "this file grew a block", not "line 412 is unjustified" — and that is the accepted cost.
// In exchange it is stable under every edit that does not change how many blocks a file has, and
// it is **self-draining in both directions**, which is the property the repo's other registries
// (`EXPECTED_RED`, `EXCLUDED_FLOWS`) are built around:
//
//   - actual > listed  → a new block landed without a reason. FAIL.
//   - actual < listed  → a block was removed or converted; the registry is claiming justification
//                        for something that no longer exists. FAIL ("trim the entry"), exactly
//                        like an `EXPECTED_RED` that comes back green.
//   - file has blocks, no entry → FAIL.
//   - entry names a file that no longer exists → FAIL (also caught by the pin, cheaply).
//
// The reasons are ordered top-to-bottom through the file as a courtesy to the reader, but the gate
// does not check order — it cannot, without line numbers, and that is the trade.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// WHAT IS OUTSIDE THE GATE, AND WHY THAT IS NOT A HOLE
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// 1. **Test code**, by policy: `*.test.ts(x)`, `*.spec.ts(x)`, `*.e2e.ts`, everything under
//    `frontend/e2e/`, and the pack test helpers (`packs/**/_helpers/**`). There were 235 blocks in
//    that tier at audit time and cleaning them was judged not worth the effort. See {@link isExempt}.
//
// 2. **`try` blocks inside embedded `bun -e` JavaScript in shell proof scripts** — 7 of them, one
//    each in `cli/scripts/game-login.sh`, `directive.sh`, `world-restart.sh`, `saved-rulings.sh`,
//    `terrain-scene.sh`, `_world-harness.sh` and `cli/seeds/_seed-harness.sh`. They are outside
//    this gate **by construction**: it walks `.ts`/`.tsx` files and never opens a `.sh`. They are
//    one-liner connectivity probes in proof scripts, not application code. This is why a naive
//    `rg '\btry\s*\{' cli` returns 51 where the gate counts 44 — don't read the difference as a
//    regression, and don't try to close it here.
//
// ─────────────────────────────────────────────────────────────────────────────────────────────
// TWO COUNTING TRAPS THIS GATE IS IMMUNE TO (the `rg` baseline was not)
// ─────────────────────────────────────────────────────────────────────────────────────────────
//
// - **A `try {` written inside a doc comment is an `rg` hit.** It bit the audit twice: documenting
//   the very pattern a wrapper replaced inflated the reported count by one. The gate parses with
//   the TypeScript compiler and counts `ts.SyntaxKind.TryStatement`, so prose is invisible to it.
//   This block of comments contains the literal several times over and contributes nothing.
// - **A `try`/`finally` with NO `catch` is still a `TryStatement`.** Two such sites exist
//   (`presentationDirector.ts`'s pump flag, `interpret.ts`'s re-entrancy depth counter). They are
//   counter/lock releases with no error handling to judge, and they still need entries.
//
// The cost of parsing rather than regexing is a `typescript` import and roughly a second of wall
// time over ~1200 files. That is the right trade for a gate whose whole job is to be exact.

import { readdirSync, statSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/** Repo root — this file lives in `<root>/scripts/`. */
export const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

/**
 * The top-level directories the gate walks.
 *
 * Deliberately an explicit list rather than "everything under the repo root". A worktree carries
 * symlinks to the workspace's `projects/` and `roadmap/` directories, and a naive recursive walk
 * would follow them out of the repo entirely. The pin test asserts this list covers every entry in
 * `package.json`'s `workspaces`, so adding a workspace without adding it here is a red test rather
 * than a silently unguarded package. `scripts/` is here too and is not a workspace — it holds one
 * non-test block today.
 */
export const SCAN_ROOTS = [
  "shared",
  "backend",
  "frontend",
  "cli",
  "packages",
  "packs",
  "scripts",
] as const;

/** Directory names never descended into, at any depth. */
const SKIP_DIRS = new Set(["node_modules", "dist", ".git", "build", "coverage"]);

/**
 * True when a repo-relative path is outside the gate's scope.
 *
 * Test code is exempt as a matter of policy (the audit scoped itself to non-test code); the pack
 * `_helpers/` directories are test machinery that happens not to carry the `.test.ts` suffix.
 */
export function isExempt(relPath: string): boolean {
  const p = relPath.split(sep).join("/");
  if (/\.(test|spec)\.tsx?$/.test(p)) return true;
  if (/\.e2e\.tsx?$/.test(p)) return true;
  if (p.startsWith("frontend/e2e/")) return true;
  if (/^packs\/[^/]+\/entries\/_helpers\//.test(p)) return true;
  return false;
}

/**
 * Every non-exempt `.ts`/`.tsx` file the gate is responsible for, repo-relative, sorted.
 *
 * Discovery is directory-driven, so "in the repo but never scanned" cannot happen for a file under
 * a scan root — the same structural property `proofScriptNames()` gives the proof-script sweep.
 */
export function gatedSourceFiles(): string[] {
  const out: string[] = [];
  const walk = (abs: string): void => {
    for (const name of readdirSync(abs)) {
      if (SKIP_DIRS.has(name)) continue;
      const child = join(abs, name);
      // lstat, not stat: never follow a symlink out of the repo (worktrees symlink projects/).
      const st = statSync(child, { throwIfNoEntry: false });
      if (!st) continue;
      if (st.isDirectory()) {
        walk(child);
        continue;
      }
      if (!/\.tsx?$/.test(name)) continue;
      const rel = relative(REPO_ROOT, child).split(sep).join("/");
      if (isExempt(rel)) continue;
      out.push(rel);
    }
  };
  for (const root of SCAN_ROOTS) {
    const abs = join(REPO_ROOT, root);
    const st = statSync(abs, { throwIfNoEntry: false });
    if (st?.isDirectory()) walk(abs);
  }
  return out.sort();
}

/**
 * The allowlist: repo-relative file → one reason per `try` block in that file.
 *
 * **Every reason is transcribed from the audit's verdict tables**, where each was written as the
 * justification an allowlist entry should carry. Reasons opening with `Rn ·` reference a shared
 * reason class from those tables; the class is restated in {@link SHARED_REASONS} below so an
 * entry is readable without the tracker, which archives to `projects/completed/`.
 *
 * **Adding an entry is a claim you have to be able to defend**, in the same register as the rest:
 * say which API throws, why that throw is not an expected rejection that belongs on `Result`, and
 * what the catch does with it. "Defensive" is not a reason. If the answer is "it wraps a throwing
 * stdlib API", the fix is a wrapper beside the existing ones (`CODE_STYLE.md`'s wrapper table) and
 * one entry here for the wrapper — not an entry here for your call site.
 */
export const TRY_ALLOWLIST: Record<string, string[]> = {
  // ── backend/ — 24 blocks ────────────────────────────────────────────────────────────────────
  "backend/src/clientErrors/intake.ts": [
    "R10 · `Bun.file(\"<moduleDir>/RELEASE\")` — absent in dev is the normal case, and the release stamp stays `undefined`.",
    "Per-record `store.appendClientError`: a store write that fails must not abort the remaining reports in the batch — `continue`, and the returned `stored` count tells the truth about how many landed.",
  ],
  "backend/src/clientErrors/symbolicate.ts": [
    "`Bun.file(mapPath).text()` + `new TraceMap(...)`. A truncated or corrupt `.map` is a *missing* map as far as symbolication is concerned; the negative is memoized like any other.",
  ],
  "backend/src/encounterPreRollProjection.ts": [
    "R12 · `previewOptInActionRiders`, per combatant.",
    "R12 · `previewAttackDeclaredChoice`, per weapon.",
    "R12 · `previewOptInRiders`, per weapon.",
  ],
  "backend/src/encounterRoomCore.ts": [
    "`handle`'s sync limb around `dispatch` — catches ONLY a `DiceExhaustedError` (an under-scripted `LVTT_DICE` stream running dry inside the resolver) and relays it as a named `unresolvable` rejection, so the sender hears the real cause instead of nothing; every other throw rethrows to `index.ts`'s R8 limb unchanged. The async limb is a `.catch` on the same predicate (`dice-exhaustion-surfaced`).",
  ],
  "backend/src/httpBody.ts": [
    "R9 · **the hoisted wrapper** — `readJsonBody<T>(c)`, the backend's one caught `c.req.json()`. The canonical blessed shape: one `try`, one throwing API, inside a `Result`-returning function. Every route narrows on the `Result` and keeps its own route-specific `400` copy.",
  ],
  "backend/src/index.ts": [
    "R8 · `roomWebSocket`'s `dispatch` — the shared `/ws` + `/ws/roster` + `/ws/encounter` limb.",
    "The `/ws/game` `game_hello` handshake. `activeGameRoom.hello` already returns a `Result` for the *expected* auth failure (→ `game_reject` + close); this `try` covers an **unexpected** throw out of it (argon2 verify, a store write) and closes the socket rather than leaving a half-authenticated connection alive. The paired `finally` releases the `authenticating` re-entrancy flag on every exit path.",
    "R8 · the `/ws/game` `handle` dispatch, same shape as the limb above.",
  ],
  "backend/src/testWorldEnv.ts": [
    "R11 · `rmSync` of the temp world inside `process.on(\"exit\")` — a leftover temp dir is harmless and there is no caller left to tell.",
  ],
  "backend/src/uploads.ts": [
    "R9 variant · `c.req.formData()` throws on a malformed `multipart/form-data` body → `400`. Same boundary, different Hono accessor, one site — deliberately **not** folded into `readJsonBody`.",
  ],
  "backend/src/world/fsStore.ts": [
    "R10 · `encounters/` (`listEncounters` → `[]` on a fresh world).",
    "R10 · `packs/` (`readPacks` → `[]`, a world with no GM packs).",
    "R10 · `sidecars/` (`readSidecars` → `[]`).",
    "R10 · one sidecar's `overlay/` dir.",
    "R10 · `scenes/` (`listScenes` → `[]`, no saved terrain presets).",
  ],
  "backend/src/world/rooms.ts": [
    "R11 · the encounter→game **decision-card** bridge; a broken bridge warns and the encounter continues.",
    "R11 · the encounter→game **decision-resolved** bridge, same contract.",
    "R4 · `parsePack(zipToRawPack(bytes))` per world `.lcp` at boot; one broken pack is logged and skipped, never fails boot.",
    "R4 · `parseSidecar` + `requireSidecarContent` per world sidecar (so it also catches `MissingContentError`). Deliberately a **pack**-granularity skip sitting right beside a per-**entry** skip; the inline comment says the two granularities are intentionally not unified.",
  ],
  "backend/src/world/sidecarAutoSync.ts": [
    "R10 · `readFile` of the repo sidecar's `manifest.json`; absent ⇒ `null` ⇒ \"repo source absent\", the expected state on a deployed box that ships no `packs/`.",
    "R10 · `readdir` of the source `overlay/` dir; absent is left for `parseSidecar`'s own integrity check to report.",
    "R4 · `parseSidecar` on the incoming pack; the throw becomes one of the `reasons` that refuse the sync and leave the world's existing copy untouched.",
  ],

  // ── cli/ — 30 blocks ────────────────────────────────────────────────────────────────────────
  "cli/src/chat-cli.ts": [
    "R13 · `restLogin` → `GameSessionError`.",
    "R7 · `runChat`.",
  ],
  "cli/src/codex-cli.ts": [
    "R7 · `runCodex`, plus an extra `TypeError` arm (an unreachable host out of `fetchCodex`'s `fetch`) mapped to `EXIT.transport`.",
  ],
  "cli/src/directive-cli.ts": ["R7 · `runDirective`."],
  "cli/src/encounter-cli.ts": [
    "R7 · `runEncounter`; the GM auth happens inside the `try` so a bad host key gets exit 3.",
  ],
  "cli/src/encounter-drive.ts": [
    "R13 · `new WebSocket(args.url)` → `EncounterSessionError`.",
    "R11 · `ws.close()` after `intentionalClose` — we are tearing down anyway.",
  ],
  "cli/src/encounter-room-verbs.ts": [
    "R7 at **verb** granularity rather than subsystem — `delete-room` connects its own `WsGameDriver`, so it owns the exit-code classification.",
  ],
  "cli/src/encounter-terrain-verbs.ts": [
    "`readFileSync` of `--config`: an unreadable path is a **usage** error (`EXIT.usage`), distinct from the `parseJson` rejection two lines below it. Phase 1.4 put the parse half on `Result`; this is the file-read half that remains.",
  ],
  "cli/src/encounter-verb-context.ts": [
    "R4 · `parseCell` throws on a malformed `\"<a,b>\"` key; re-tagged as an `EncounterSessionError` so the verb reports a clean usage error instead of a raw parse throw.",
  ],
  "cli/src/errors-cli.ts": [
    "`fetch` to `GET /api/client-errors` throws when the server is unreachable → `EXIT.transport` with the origin named. The catch **is** the exit-code map, so there is no caller to hand a `Result` to.",
  ],
  "cli/src/world-cli.ts": [
    "R7 · `runWorld`, the same transport-boundary shape as `runCodex`: `fetchLoadReport`'s `fetch` throws a `TypeError` on an unreachable host → `EXIT.transport` with the origin named, and a server that answers WITHOUT a `load` report (a deployment predating it) throws a named `Error` → `EXIT.failed`. The catch **is** the exit-code map, so there is no caller to hand a `Result` to.",
  ],
  "cli/src/game-cli.ts": ["R7 · `runGame`."],
  "cli/src/game-directive.ts": [
    "R13 · `restLogin` → `DirectiveSessionError`, with a re-raise guard so an already-typed error survives unchanged.",
  ],
  "cli/src/game-session.ts": [
    "R13 · `restLogin` → `GameSessionError`; re-raises an already-typed one so the non-GM message survives.",
  ],
  "cli/src/gameLogin.ts": [
    "The CLI's REST boundary — `fetch` to `/api/game/login` throws when the backend is down, and that becomes `GameLoginError(\"… is the backend running?\")`. The CLI-side analogue of R1; unlike the frontend's it has no `Result` caller to serve, because every consumer is an R13 site that re-tags it.",
    "`res.json()` on a **non-2xx** body, which is not guaranteed to be JSON. The catch deliberately leaves `reason` `undefined` and the status-only message still ships.",
  ],
  "cli/proofs/harness.ts": [
    "`JSON.parse` of a CLI output line that starts with `{` but may be human text; an unparseable line is skipped, not an error.",
  ],
  "cli/src/main.ts": [
    "`specFromFlags` throws `SelectorError` — a structured domain error caught at exactly one boundary and turned into `EXIT.usage`; **anything else is re-raised** (`throw err`). The blessed `ResolveError`/`LcpArchiveError` shape.",
    "`resolveSelector` throws the same `SelectorError`, caught at this second boundary and turned into `EXIT.usage`; anything else is re-raised.",
    "R7 · the subsystem dispatch (`sub.run`).",
    "R7 · the top-level handler dispatch; the `SessionError` arm is the presence family's transport classification.",
  ],
  "cli/src/overlay-cli.ts": [
    "R7 · `runOverlay`; a file read, a `JSON.parse` of an entry file, or a structural `parseSidecar` throw (missing manifest, stray file) is reported as `EXIT.failed`.",
  ],
  "cli/src/roster-cli.ts": [
    "R7 · `runRoster`; the pack load + driver connect run inside the same `try`, so a pack read failure gets the same classification.",
  ],
  "cli/src/roster-session.ts": ["R13 · `authenticateCli`'s `restLogin` → `RosterSessionError`."],
  "cli/src/roster.ts": [
    "R10 · `readdir` of the packs dir → `[]`.",
    "R4 · `loadPackFromZip` per `.lcp`; one bad pack warns and is skipped, mirroring the server's boot tolerance in `backend/src/world/rooms.ts`.",
  ],
  "cli/src/wsRoundTrip.ts": [
    "R13 · `new WebSocket(url)` inside the `Promise` executor; rejects with the caller's `makeError`.",
    "R11 · `ws.close()` inside `finish`, the teardown path.",
    "`opts.result()` is a caller-supplied callback that may throw (a driver asserting on what it observed); routing it through `reject` is what makes a bad result a rejected promise instead of an unhandled throw in the executor.",
    "`opts.onMessage` throwing from inside `ws.onmessage` — **outside** the executor's synchronous frame, so it would otherwise surface as an unhandled exception *and* hang to the hard timeout. Routes it through the same `finish(err)` path so a local reject fails fast. The inline comment carries the full mechanism.",
  ],

  // ── frontend/ — 17 blocks ───────────────────────────────────────────────────────────────────
  "frontend/src/lib/api.ts": [
    "R1 · **the hoisted wrapper** — the single `try` in `request(...)`: `fetch` throws on a network failure and `res.json()` on a malformed body; both are expected rejections of a REST call and come back as `err(message)`. Replaces five call-site catches. The functions TanStack Query *does* consume (`fetchHealth`) still throw, and the header says why.",
  ],
  "frontend/src/lib/browserStorage.ts": [
    "**The canonical hoisted wrapper** — Phase 1.2's private `withStorage`, the module's single `try`, covering all four Web Storage failure modes (absent global, throwing property getter, throwing method, unserializable input). Every public storage accessor routes through it. This is the shape the allowlist exists to bless.",
  ],
  "frontend/src/lib/compendium.ts": [
    "R4 · `parseSidecar` per world sidecar; a malformed sidecar is collected into `errs` and the rest still load.",
    "R4 · `loadPackFromZip` per world pack; one unparseable `.lcp` must not cost the whole compendium.",
  ],
  "frontend/src/lib/dice/DiceOverlay.tsx": [
    "`new THREE.WebGLRenderer(...)` (and `stage.warmup()`'s GL calls) throw when the browser refuses a WebGL context — driver reset, software renderer, or Chrome's ~16-context-per-page cap with Pixi already holding one. Must be caught synchronously in the effect or an uncaught throw costs the encounter, not just the dice.",
  ],
  "frontend/src/routes/home/shell/backdrop/NarrativeBackdrop.tsx": [
    "`new PlanetStage(...)` builds a `THREE.WebGLRenderer`, which throws when the browser refuses a WebGL context (no GPU, a blocklisted driver, the e2e harness's default Chrome). Caught in the mount effect so the narrative backdrop falls back to its type alone instead of taking down the shell.",
  ],
  "frontend/src/lib/encounter/presentationDirector.ts": [
    "R6 · the serial pump's `running` flag, released in `finally` so a throw mid-drain can't wedge the animation queue for the session.",
  ],
  "frontend/src/lib/encounter/remoteEncounterController.ts": [
    "R3, used as a *predicate*: \"would this declared move raise a checkpoint decision?\" is answered by catching the signal (`return thrown instanceof NeedsDecisionSignal`). Client-side prediction of a server-side halt; the signal class is the only thing that carries the answer.",
  ],
  "frontend/src/lib/errorReporting/reporter.ts": [
    "`JSON.stringify` throws on a circular or exotic thrown value (and `String()` can itself throw on a hostile `toString`). This is the `JSON.parse`/`parseJson` pattern in the other direction; no `stringifyJson` wrapper exists yet — a candidate if a second site ever appears.",
    "The crash reporter's last-resort self-containment: `captureError` returns `void` and is called from `window.onerror` / an error boundary, so there is no caller to hand a `Result` to, and a reporter that surfaces its own failure re-enters the very path it is reporting. The `reporting` re-entrancy flag is released in the paired `finally`.",
    "`fetch` throws when offline or the server is unreachable; the queue is deliberately left untouched so the next trigger retries.",
  ],
  "frontend/src/lib/game/restLogin.ts": [
    "`fetch` network failure → `err({ status: 0, reason: null })`. Already the sanctioned shape: a single boundary `try` inside a function that returns `Result`.",
  ],
  "frontend/src/lib/game/useGameSession.ts": [
    "`fetch(GAME_SLOTS_PATH)` + `res.json()`; `null` is the documented \"the fetch itself broke\" signal, distinct from \"fetched, empty-ish\". The `finally` clears the in-flight dedupe ref.",
  ],
  "frontend/src/lib/remoteController.ts": [
    "R5 · the optimistic-apply path. A caught throw is a bug and fails OPEN (still sent); `!result.ok` is an expected rejection and stays unsent.",
    "R5 · the rebase-replay loop. A replayed unacked command that throws is dropped exactly like one that returns `!ok`, with a `devDebug` line; left uncaught it would abort the loop before `this.unacked`/`this.history` are reassigned and freeze the client on stale state.",
  ],
  "frontend/src/lib/roomWs.ts": [
    "`ws.send()` throws if the socket dies between the `readyState === OPEN` check and the send — an unavoidable TOCTOU on the DOM WebSocket API. The close handler owns recovery; the keepalive tick must not become an unhandled throw inside a `setInterval`.",
  ],
  "frontend/src/lib/sfx/SfxEngine.ts": [
    "R2 · **the hoisted wrapper** — the class's single `try`, in the private `swallow(call)`. Deliberately a *channelling* helper with no lifecycle role, so routing a call through it cannot move when or whether the `AudioContext` comes up; `ensureInit` remains the only path to `synth.init()`. Replaces five call-site catches.",
  ],
  "frontend/src/lib/sfx/synth.ts": [
    "R2 · `ctx.createBufferSource()`/`createBuffer()` inside the first-gesture unlock handler; a browser without buffer-source support degrades silently rather than killing the gesture listener.",
  ],

  // ── packages/ — 17 blocks ───────────────────────────────────────────────────────────────────
  "packages/compendium/src/index.ts": [
    "R4 · `parsePack(zipToRawPack(bytes))` per stored pack in `rebuildCompendiumFromStore`; a stored pack whose bytes no longer parse is reported via the `onError` callback and skipped, so one bad pack can't fail the whole reload.",
  ],
  "packages/compendium/src/lcp-zip.ts": [
    "Wraps fflate's `unzipSync` (third-party) into `LcpArchiveError(\"Could not read .lcp file: not a valid ZIP archive\", { cause })`.",
    "Wraps fflate's `strFromU8` (third-party) into `LcpArchiveError(\"Could not decode <member> as UTF-8 text\", { cause })`.",
    "Rethrows `JSON.parse` as `LcpArchiveError(\"<member> is not valid JSON\", { cause: err })`. **Ruled and closed 2026-08-13:** `CODE_STYLE.md` blesses distinct structured loud-failures off the `Result` channel, and `LcpArchiveError` with a preserved `cause` is that pattern. Converting to `parseJson` would drop the `cause` chain (it flattens the thrown value to a string), and `packages/compendium` carries no `@lancer-vtt/shared` dependency, so the alternative also means a new edge in the package graph.",
  ],
  "packages/compendium/src/validate.ts": [
    "An **assertion** in a hand-run demo/validation script: the block exists to prove `requireById` throws `MissingContentError` for an unloaded id, and it re-raises anything else (`if (!(e instanceof MissingContentError)) throw e`). Catching *is* the assertion; there is nothing to convert.",
  ],
  "packages/rules/src/encounter/effects/interpret.ts": [
    "R6 · the `forced_save_declared` re-entrancy depth counter (`forceSaveDepth`), decremented on every exit path including a thrown `NeedsDecisionSignal`.",
  ],
  "packages/rules/src/encounter/declaredReactions.ts": [
    "R3 · an accepted declared-window reaction's own effect (a nested `choose`): the halt returns `needs_decision` routed to the reactor, the attack echoed for re-submission like every other attack-window halt.",
  ],
  "packages/rules/src/encounter/referee/refereeIntent.ts": [
    "R3 · an activation's own walk that provokes reactions (Impale): the move-checkpoint gather halts into `needsDecision` with the activation echoed for re-submission, the same round-trip `refereeMove` makes.",
    "Catches `ResolveError` — a distinct structured loud-failure class (6 throw sites, all \"unknown combatant id / no such overlay action\") — and turns it into `rejected(state, err.message, \"unresolvable\")`. Anything else is re-raised. Same blessed shape as `MissingContentError`; Result-ifying it would mean a new variant threaded through `resolve`/`resolveActivate`/`resolveStabilize`/`resolveOvercharge` and the `targeting` helpers, i.e. the engine's whole return contract, for a failure only a stale client or a bug can produce.",
    "R3 · the observed-move window on a resolution's own walk (Rapid Response on a Strafe or Impale): an unanswered watcher offer halts into `needsDecision` with the activation echoed, its recorded dice replaying the resolution on the answer.",
  ],
  "packages/rules/src/encounter/referee/refereeMove.ts": [
    "R3 · the rest of a move held for Covering Fire (`refereeHeldRemainder`): its hazard chain can raise a System Trauma pick like any move's. It is its own dice chain with its own recording wrapper, echoed on the halt.",
    "R3 · a reaction move (`refereeReactionMove`: Rapid Response's Boost, Defensive Grapple's Relocation): its movement checkpoint (an Overwatch against the reactor) and its post-move hazard chain halt into `needsDecision`, echoing the reactor's own intent with its one recording wrapper's log.",
    "R3 · the `skipCheckpoint` early return's own halt window — a placement/zero-distance move gathers no checkpoint but still runs the post-move hazard chain, which can raise a System Trauma pick. Echoes ITS OWN recording wrapper's log, not the gather's (that instance does not exist on this path).",
    "R3 · the GM override's forced move (`refereeForcedMove`, `decisions/0209`): the same checkpoint window and post-move hazard chain as a gameplay move, halting into `needsDecision` with the plain `request_move` echoed (`refereeForce` re-wraps it). One catch spans both, as below.",
    "R3 · the move-checkpoint window (Overwatch and friends) AND the post-move hazard chain behind it, halting into `needsDecision` with the intent echoed for re-submission. One catch spans both so the two halts echo the identical continuous dice prefix.",
  ],
  "packages/rules/src/encounter/overcharge.ts": [
    "R3 · Overcharge's heat cascade — a Reactor Stabilizer's keep-or-reroll on the Overheating roll THROWS a `NeedsDecisionSignal`, and this catch turns it into the resolve's `needs_decision`. Nothing is applied at the throw; the echoed recorded dice replay the heat roll and the first Overheating roll.",
  ],
  "packages/rules/src/encounter/resolve/activate.ts": [
    "R3 · an unanswered `choose` inside an activated action's effect.",
  ],
  "packages/rules/src/encounter/resolve/attack.ts": [
    "R3 · the declared-phase trigger fire; the only catch site a declared-phase `move_self_toward_target` halt can reach (carries `reachableCells`).",
    "R3 · `catchDecision`: a halt that escapes every inner catch site, i.e. a `gm_ruling` in a modifier condition during the pre-roll fold.",
    "R3 · the attack outcome's raise: an unanswered outcome replacement (Hunker Down, Barrel Roll, Valiant Aid) or reaction to it (Turret Attack, Acrobatics, a bystander), `who` defaulting to the attacker. Iterate-pure: the whole resolution re-runs from the top against the recorded dice and choices.",
  ],
  "packages/rules/src/encounter/resolve/attackTriggerFires.ts": [
    "R3 · the on_hit/on_crit fire.",
    "R3 · the on_miss fire.",
  ],
  "packages/rules/src/encounter/referee/refereeIdentityAction.ts": [
    "R3 · Jockey Menu's Damage option — `interactive: true` makes `resolveDamageCascade` THROW a `NeedsDecisionSignal` (the CARRIER's System Trauma pick, and the structure-loss interception window ahead of it) rather than auto-pick, and this is the catch that turns it into the plan's `needsDecision`. It spans the whole `choice` switch so Shred's heat cascade is already inside it when Phase 3 step 10 threads that conduit. Nothing has been applied at the throw (the scratch executor is not created until after), so aborting here leaves no partial state.",
  ],
  "packages/rules/src/encounter/referee/refereeGmDamage.ts": [
    "R3 · the GM-adjudicated damage cascade's System Trauma prompt — `interactive: true` makes `routeFinalDamage` THROW a `NeedsDecisionSignal` rather than auto-pick, and this is the catch that turns it into the plan's `needsDecision`. Nothing has been applied at the throw (the scratch executor is not created until after), so aborting here leaves no partial state.",
    "R3 · the damage notification fire after the adjudication (`fireDamageTakenInto`, interactive): a forced attack it queues (Aggression's swing) can halt on its target's Brace offer, and this catch turns that `NeedsDecisionSignal` into the plan's `needsDecision`. The scratch pass is discarded on the halt, and the echoed recorded dice replay the adjudication and the swing.",
  ],
  "packages/rules/src/encounter/referee/refereeDeployAction.ts": [
    "R3 · Disarm Mine's failed check — the burst runs `interactive: true`, so `resolveMineDisarm` THROWS a `NeedsDecisionSignal` (a caught mech's System Trauma pick) rather than auto-pick, and this is the catch that turns it into the plan's `needsDecision`. Nothing has been applied at the throw (the scratch executor is not created until after), so aborting here leaves no partial state.",
    "R3 · Detonate Mine — the same burst, run `interactive: true`, THROWS a `NeedsDecisionSignal` for a caught character's Bondmate's Intercede offer or a caught mech's System Trauma pick, and this catch turns it into the plan's `needsDecision`. Nothing has been applied at the throw, as above.",
  ],
  "packages/rules/src/encounter/referee/refereeEndTurn.ts": [
    "R3 · the whole `driveEndTurn` chain — `interactive: true` makes the burn tick / dangerous-terrain check / meltdown detonation THROW a `NeedsDecisionSignal` (a System Trauma pick, or the structure-loss interception window ahead of it) rather than auto-pick, and this is the catch that turns it into the plan's `needsDecision`. `refereeCommand` itself never wraps its body in a catch (the raw command tier supplies no `choices`/`interactive` and so cannot throw); this is the ONE caller that can, and the one catch that must.",
  ],
  "packages/rules/src/encounter/events/loop.ts": [
    "try/finally, no catch: `raise` pops its running-event stack even when a trigger throws, because a caller inside the same intent can catch the throw (a forced attack's `ResolveError`) and keep raising, and the stack is what sets every later event's default cause. Nothing is swallowed.",
    "try/finally, no catch: a boundary delivery pops the running-event stack even when the listener throws (a halt), for the same reason as `raise`'s. Nothing is swallowed.",
    "try/finally, no catch: `boundary` clears its deferred queue even when the landing or a delivery throws (a halt re-runs the intent from the top), so no stale listener is delivered by a later boundary on the same loop. Nothing is swallowed.",
  ],
  "packages/rules/src/encounter/referee/forcedAttacks.ts": [
    "Catches `ResolveError` from a forced attack's nested `resolve()` (the carrier's weapon or the target no longer resolvable) and turns it into a warned no-op for that one attack; anything else is re-raised. Same blessed shape as `refereeIntent`'s own `ResolveError` catch — the triggering resolution still commits.",
  ],
  "packages/rules/src/encounter/resolve/damageApply.ts": [
    "R3 · the structure-damage substitution arm (Sniper's Mark) — its notification pass (a `choose` in an `on:\"damage\"` clause) and its cascade's structure-loss interception / System Trauma prompt, `who` defaulting to the target.",
    "R3 · the Brace reaction window (`who` defaults to the target).",
    "R3 · the per-instance damage loop's System Trauma prompt; iterate-pure, so aborting mid-loop is safe (the partially-built steps are discarded).",
    "R3 · `settleDamage`, the settled-damage pass (`gatherSettledDamageOutcome`, Aggression) all three arms share — a `choose` in a `dealt` clause's body halts through the ordinary signal, `who` defaulting to the target.",
    "R3 · the Reliable-floor branch's damage window (`gatherReliableMissReaction` — Rebound's offer, dressed with the incoming-damage preview, and a `choose` in an automatic clause), `who` defaulting to the target.",
    "R3 · the Reliable-floor branch's System Trauma prompt from routing the floor, `who` defaulting to the target.",
  ],

  // ── packs/ — 3 blocks ───────────────────────────────────────────────────────────────────────
  "packs/session-one/scripts/build-lcp.ts": [
    "R10 · `readdir(CONTENT_DIR)` in the pack builder; an absent content dir is a build-time usage error and the catch calls `die(...)` with the path named.",
    "R4 · the post-build round-trip check re-reads the archive through `zipToRawPack` — the exact entry point the server boot path uses — and turns its throw into a named build failure. Catching here is the point of the check: it exists so a bad archive fails the build instead of the world boot.",
    "R4 · the same round-trip check's `parsePack` half, turning a schema rejection into a named build failure.",
  ],

  // ── scripts/ — 9 blocks ─────────────────────────────────────────────────────────────────────
  "scripts/e2e-reap.ts": [
    "R10 one tier over: `process.kill(-pgid, …)` throws `ESRCH` when the flow's process group is already empty, which is the normal answer after a flow exits cleanly. The catch returns `false` for exactly that code and rethrows anything else; the kernel signals \"no such group\" by failing, as `fs` signals absence by throwing.",
  ],
  "scripts/remote/route.ts": [
    "Fail-open, as the queue's own `acquire` is: `macSlotFree` reads the Mac queue to decide whether `local-first` should go remote, and a broken queue (FFI missing, state dir unwritable, a wedged mutex) answers \"free\", so the run stays local exactly as it would with no remote mode.",
  ],
  "scripts/remote/sync.ts": [
    "R6 · `buildPayload`'s `try`/`finally`: the temp dir that stages the dirty-state tar is removed on every exit path. Nothing is caught; the work inside returns a `Result`.",
  ],
  "scripts/test-queue-lib.ts": [
    "R6 · `withMutex`'s `try`/`finally`: the queue mutex is a kernel flock, released on every exit path including a throw from the body. Nothing is caught.",
    "R10 · `readConfig`: `config.json` is absent until the first enqueue writes it, and a half-written or hand-edited file must not stop the queue; the catch returns the default capacities.",
    "Reap containment: one unreadable ticket (truncated JSON from an owner killed mid-write, or a recorded process group we may not signal) must not stop the reap of the others or fail the run that is reaping. The catch skips that ticket, and the `finally` closes the probe fd.",
    "Fail-open by design (`projects/test-run-queue.md`, Design §8): any queue failure in `acquire` (FFI missing, state dir unwritable, a wedged mutex) prints `[queue] DISABLED: <why>` and runs the caller unqueued, because a broken queue must never block a test run.",
  ],
  "scripts/pcb-stamp.ts": [
    "Instrumentation that must never fail a run: `appendFileSync` to the workspace's loopback-PCB log throws on a missing directory, a full disk or a permission change, and a lost stamp is strictly better than a red `bun run test` / `bun run e2e`. The catch drops the stamp and nothing else sits inside it.",
  ],
  "scripts/verify-comment-only.ts": [
    "R10 one tier over: `git show <ref>:<path>` via `execFileSync` exits non-zero (and so throws) when the path does not exist at that ref, which is the expected answer for a file added or deleted between the two refs. The catch returns the absent value; `git` signals \"no such blob\" by failing, exactly as `fs` signals absence by throwing.",
  ],

  // ── shared/ — 2 blocks ──────────────────────────────────────────────────────────────────────
  "shared/src/result.ts": [
    "**The canonical blessed shape** — `parseJson<T>(raw)`, the repo's one caught `JSON.parse`: one `try`, one throwing stdlib API, inside a `Result`-returning function. Every other parse site reads through it.",
    "**The canonical blessed shape** — `parseUrl(raw, base?)`, the repo's one caught `new URL(...)`, with seven call sites listed in its header.",
  ],
};

/**
 * The shared reason classes from the audit's Phase 2.1 and 3.1 verdict tables, restated here so an
 * `Rn ·` reference in {@link TRY_ALLOWLIST} resolves without the tracker. 14 classes cover 74 of
 * the 94 surviving blocks — that concentration is the audit's main structural finding, and it is
 * why most entries are one line.
 *
 * Not read by the gate. It is documentation, and the pin asserts the two directions match — every
 * `Rn` an entry references is defined here, and every class defined here is still referenced by at
 * least one entry. The second direction is the same self-draining property the registry itself
 * has: **R14 (`new URL` guard) is absent below for exactly that reason.** All seven of its sites
 * were retired into the `parseUrl` wrapper by the 2.3 and 3.3 hoists, so the class has no surviving
 * member and keeping it would leave a reason nobody can trace to a block.
 */
export const SHARED_REASONS: Record<string, string> = {
  R1: "REST-fetch boundary — `frontend/src/lib/api.ts` throws on a non-2xx or a `fetch` network failure, deliberately, because most of its surface is consumed by TanStack Query (a throw-based contract). Hoisted into one `request(...)` wrapper in 2.3.",
  R2: "AudioContext / Web Audio boundary — Web Audio genuinely throws (no `AudioContext` in the realm, a locked-down or headless environment, a browser refusing a buffer source) and a sound must never throw into or block its caller. Do NOT change when or whether audio initializes; only how the failure is channelled.",
  R3: "`NeedsDecisionSignal` control-flow transport — the interactive round-trip is a thrown signal class raised deep in the effects interpreter and caught at the resolution boundary, where it becomes a `needs_decision` result. A structured non-error signal deliberately off the `Result` channel; the only alternative is threading a `Result` through every interpreter frame. Every such catch re-raises anything that is not a `NeedsDecisionSignal`.",
  R4: "Throwing in-repo parse API — wraps a parse function that throws by design (`parseSidecar`, `parsePack`/`zipToRawPack`, `loadPackFromZip`, `parseCell`) so one bad artifact is reported and skipped instead of failing the whole load. The throw belongs to the callee; Result-ifying it is a cross-package signature change.",
  R5: "Reducer-bug containment, fails open — catches a genuine programmer error thrown out of the reducer, distinguishes it explicitly from the `!result.ok` expected-rejection arm beside it, reports it, and continues. The two paths are deliberately separate.",
  R6: "`try`/`finally`, no `catch` — a depth/lock counter released on every exit path including a thrown signal. Nothing is caught and nothing is swallowed; it is in the count only because the gate anchors on `TryStatement`.",
  R7: "CLI subsystem dispatch → exit code — the single `try` wrapping a whole subsystem's verb dispatch in its `run<X>` entry. Its only job is the exit-code contract: a typed session error → `EXIT.transport` (3), anything else → `EXIT.failed` (1). This IS the process boundary; there is no caller above it to hand a `Result` to. Not hoisted: each `run<X>` does its own setup inside the `try` and names a different error class, so a shared helper would have to take the body as a thunk.",
  R8: "ws-handler sync-throw containment — `void Promise.resolve(room.handle(…)).catch(onError)` wrapped in a `try` because `handle` is not `async`, so a pre-`await` throw escapes the promise chain entirely and kills the server process. Log and survive. Pinned by `backend/src/wsSyncThrowContainment.integration.test.ts`.",
  R9: "Hono request-body boundary — `c.req.json()` / `c.req.formData()` throws on a malformed body and the catch is the HTTP boundary turning it into a route-specific `400`. The HTTP response IS this tier's error channel. The JSON half is hoisted into `readJsonBody` (`backend/src/httpBody.ts`); each route keeps its own `400` copy.",
  R10: "Absent-directory / absent-file probe — `readdir`/`readFile`/`stat`/`Bun.file` on a path that legitimately may not exist yet. ENOENT IS the expected answer and the catch returns the empty/absent value. Not hoisted: the nine sites span three APIs and three absent-values, so a general-enough wrapper buys one line per site and a narrow one crosses a package boundary for five.",
  R11: "Fire-and-forget best-effort — a call whose failure must never propagate because nothing useful can be done and no caller is waiting: a temp-dir cleanup in `process.on(\"exit\")`, a `ws.close()` during teardown, a cross-room notification bridge.",
  R12: "Discovery-probe containment, reports and continues — R5 one tier over. A bug thrown out of a preview/discovery helper is caught per item, reported through an explicit failure channel (`ctx.reportProbeFailure`), and the loop continues, so one broken carrier or weapon cannot blank the whole broadcast.",
  R13: "Typed session-error rethrow at the transport seam — a `restLogin(...)` or `new WebSocket(url)` call whose throw is re-wrapped as the family's typed session error, purely so R7 upstream can classify it as `EXIT.transport`. The throw belongs to the callee; the catch exists only to re-tag it for the exit-code map.",
};
