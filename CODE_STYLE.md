# CODE_STYLE.md

Style rules that apply across every workspace (`shared/`, `backend/`, `frontend/`, `packages/`). These live here, at the repo root, because that's the lowest level that contains every site they govern. They're enforced mechanically where possible (see "Enforcement"); the prose here is the *why* so a rejection at lint time is never a mystery.

## `type`, never `interface`

Declare object shapes with `type`, not `interface`. One declaration form across the codebase means no decision to make, no accidental declaration-merging, and uniform behavior with unions, intersections, and mapped types.

```ts
// no
interface PilotData {
  id: string;
  owner: string;
}

// yes
type PilotData = {
  id: string;
  owner: string;
};
```

## `undefined`, never `null`

Use `undefined` to mean "absent." Never introduce `null`. One absence value means no `x === null || x === undefined` double-checks, no `?? ` vs `||` confusion, and a single optional convention (`field?: T` reads as `T | undefined`).

```ts
// no
let frameId: string | null = null;
function find(id: string): Pilot | null { ... }

// yes
let frameId: string | undefined = undefined;
function find(id: string): Pilot | undefined { ... }
```

Boundary note: external surfaces we don't control can still hand us `null` — `JSON.parse`, the DOM (`element.parentNode`), some third-party APIs. Normalize it to `undefined` at the boundary (`value ?? undefined`) rather than letting `null` leak inward. Persisted JSON and the wire protocol are *ours*, so they prefer `undefined`-shaped data (absent keys) over `null`.

This rule is **guidance, not lint-enforced** — unlike the other two, the push gate does not reject `null`. The linter can't cleanly express it (it would flag every `null` from a library, a validated file, or a persisted shape), so we keep it as a convention here and clean up new code by judgment rather than by gate. `null` is acceptable when it comes from libraries we don't control, from files validated at a boundary, or as part of a persisted-data shape we're matching; prefer `undefined` everywhere we have the choice.

## `Result`, never `throw`, for an expected rejection

An operation with an *expected* rejection — a reducer rejecting a command, a budget check, any "this can legitimately fail" path — returns the shared `Result<V, E = string>` (`shared/src/result.ts`: `ok(value)` / `err(reason)`), never `throw`. A caller can't reach `.value` without narrowing on `if (!r.ok)`, so a forgotten rejection is a tsc error, not a runtime crash. Construct with `ok(...)`/`err(...)`, read with `if (r.ok)`; the trusted-apply escape hatch `unwrap(r)` (returns `.value`, throws `.error`) is only for paths where a rejection would be a genuine bug.

```ts
// no — the failure is invisible in the type; a caller can forget to catch it
function applyEquipWeapon(...): ApplyResult {
  if (slotOccupied) throw new CommandError("slot occupied");
  ...
}

// yes — the failure is in the signature and tsc-enforced
function applyEquipWeapon(...): Result<ApplyResult, CommandError> {
  if (slotOccupied) return err(new CommandError("slot occupied"));
  ...
}
```

**Wrap a throwing stdlib API once, at the boundary — never at the call site.** The wrappers that exist today, all `Result`-returning:

| wrapper | wraps | lives in |
|---|---|---|
| `parseJson<T>(raw)` | `JSON.parse` | `shared/src/result.ts` → `@lancer-vtt/shared` |
| `parseUrl(raw, base?)` | `new URL(...)` | `shared/src/result.ts` → `@lancer-vtt/shared` |
| `decodeMessage<T>(raw)` | the wire decode (a `JSON.parse` + cast) — **use this in any ws `onMessage`** | `shared/src/codec.ts` → `@lancer-vtt/shared` |
| `readJsonBody<T>(c)` | Hono's `c.req.json()` — **use this in any route that reads a JSON body**; keep your own route-specific `400` copy | `backend/src/httpBody.ts` |
| `storageGet` / `storageSet` / `storageRemove` / `storageGetJson` / `storageSetJson` | Web Storage | `frontend/src/lib/browserStorage.ts` |

Two helpers sit beside them without being `Result`-returning wrappers, because they are the *other* half of the same job:

| helper | what it does | lives in |
|---|---|---|
| `errorMessage(thrown)` | `thrown instanceof Error ? thrown.message : String(thrown)` — the message out of an unknown thrown value. **Use it in every `catch`** rather than writing the ternary again (there were 31 copies) or reaching for a bare `String(err)`, which renders `"Error: …"` where you wanted the bare message. | `shared/src/result.ts` → `@lancer-vtt/shared` |
| `httpOriginOf(url)` | the http(s) origin a ws/http server URL's REST endpoints live on (scheme forced, path/query/fragment stripped) | `shared/src/result.ts` → `@lancer-vtt/shared` |

Reach for those instead of hand-rolling another `try`/`catch` around the same API. If you need a *new* one, put it beside the existing wrappers rather than inline at your call site — the whole point is that the API is caught in exactly one place, so the next author finds a wrapper instead of writing a fifth copy of the same guard.

**Call-site-at-a-time wrapping is where essentially all of the mess came from.** The 2026-08 audit (`projects/completed/try-catch-audit.md`) measured it: of the 154 non-test `try` blocks in the repo, the single largest cluster was 28 Web Storage guards spread across 10 frontend files, and they collapsed into the five functions in `browserStorage.ts`. The same shape repeated four more times — nine hand-rolled ws `decode` guards → `decodeMessage`, five REST call-site catches → `api.ts`'s `request`, five Hono body guards → `readJsonBody`, seven `new URL` guards → `parseUrl`. Every one of those was somebody writing the obvious local guard rather than looking for a wrapper. **Look for the wrapper first.**

### `throw` is narrowed, not banished

`throw` stays for **genuine programmer errors / bugs** (a real `TypeError`, an impossible state) and for **distinct structured loud-failures that aren't on the `Result` channel**. The audit enumerated the four classes that qualify today, so you can recognise one on sight instead of re-deriving the judgement:

- **`MissingContentError`** — a referenced content id that doesn't resolve.
- **`NeedsDecisionSignal`** — the interactive round-trip's *control-flow* transport: raised deep in the effects interpreter, caught at the resolution boundary, where it becomes a `needs_decision` result. A structured non-error signal, deliberately off `Result`; the alternative is threading a `Result` through every interpreter frame.
- **`ResolveError`** — the encounter engine's "unknown combatant id / no such overlay action", caught at exactly one boundary and turned into a `rejected(...)`.
- **`LcpArchiveError`** — a malformed `.lcp`, carrying a preserved `cause` chain a `Result<_, string>` would flatten.

The common shape: a *distinct class*, thrown for a failure the `Result` channel would have to grow a whole new variant to carry, and caught at exactly one place that **re-raises anything that isn't it**. That last clause is not optional — a bare `catch {}` around a signal swallows real bugs with it.

### Boundary catches legitimately survive — this repo does not ban `try`

**Do not read any of the above as "no `try`/`catch`."** The audit classified every non-test block in the repo and 74 of the 94 survivors are boundary handling or blessed `throw`s that were correct as written: a `readdir` on a directory that legitimately may not exist yet, a CLI subsystem's one catch that turns a typed session error into an exit code, a Hono route turning a malformed body into a `400`, a `ws.send()` guarding an unavoidable TOCTOU. Those are the error channel of their tier, and there is often no caller above them to hand a `Result` to at all.

The convention is therefore not *"no `try`/`catch`"* — it is **every `try`/`catch` earns its place with a stated reason.**

That is mechanically enforced. `bun run lint` runs `scripts/try-gate.ts`, which parses every non-test `.ts`/`.tsx` file, counts `TryStatement`s per file, and requires each to be justified in `scripts/try-allowlist.ts` — one written reason per block. A new unjustified block fails the gate, and so does a reason left behind for a block that no longer exists. Test code is exempt. When the gate stops you, the question to answer is the one an allowlist entry has to answer: *which API throws, why is that throw not an expected rejection that belongs on `Result`, and what does the catch do with it?* If the answer is "it wraps a throwing API," the fix is a wrapper in the table above plus one entry for the wrapper — not an entry for your call site. Read `scripts/try-allowlist.ts`'s header before adding one; it carries the full rationale, the shared reason classes, and what sits outside the gate.

The rationale for the `Result` type itself (and the homegrown-vs-`neverthrow` call) is in `decisions/0013-homegrown-result-type.md`.

## Named arguments past three parameters

A function or method taking **more than three** arguments takes a single options object instead of a positional list. At call sites with four-plus positionals, nobody can tell `spawn(a, b, c, d, e)` apart without opening the signature; named fields are self-documenting and order-independent, and adding an optional field doesn't churn every caller.

```ts
// no — five positionals, unreadable at the call site
function spawnCombatant(id, name, hp, controllerSlotId, pos) { ... }
spawnCombatant("c1", "Goblin", 10, "alice", { q: 0, r: 0 });

// yes
type SpawnCombatant = {
  id: string;
  name: string;
  hp: number;
  controllerSlotId: string;
  pos: HexCoord;
};
function spawnCombatant(args: SpawnCombatant) { ... }
spawnCombatant({ id: "c1", name: "Goblin", hp: 10, controllerSlotId: "alice", pos: { q: 0, r: 0 } });
```

Three or fewer positional arguments is fine — don't wrap `add(a, b)` in an object. The line is *strictly* more than three.

## Enforcement

`bun run lint` is the gate, and `.githooks/pre-push` runs it (then `bun run typecheck`) before a push leaves the machine. It carries four enforcers:

| rule | enforced by | verdict |
|---|---|---|
| `type`, never `interface` | oxlint `typescript/consistent-type-definitions` | hard-gated |
| named arguments past three | oxlint `max-params` | hard-gated |
| every `try`/`catch` carries a written reason | `scripts/try-gate.ts` + `scripts/try-allowlist.ts` | hard-gated |
| no bare `as Combatant` (it switches excess-property checking off); a knowingly partial fixture goes through `partialCombatant()` | `scripts/cast-gate.ts` + `scripts/cast-allowlist.ts` | hard-gated, test code included |
| `undefined`, never `null` | — | **guidance only** (see above); the linter can't express it cleanly |
| `Result` over `throw` for a *new* expected rejection | tsc, partially | tsc forces you to *handle* a `Result` (no `.value` without narrowing); **choosing** `Result` over `throw` is still on the author. The try-gate catches the common failure mode downstream — you can't add the `catch` without justifying it. |

Fix a violation, don't suppress the rule. (History: the first two rules came from the `lint-and-style-enforcement` project; the try-gate from `try-catch-audit`; the cast-gate from `combatant-cast-suppression`.)
