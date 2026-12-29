/**
 * `CombatApp` (and therefore `usePresentationDirector`) stays MOUNTED through a reconnect, so this
 * hook's own internal `prevConn` ref has to detect the disconnected→connected edge across a live
 * drop within a SINGLE mount — not merely across a remount, where the edge would be trivially true
 * because the ref started fresh. This test renders the hook directly (mirroring the sibling
 * `useRoomController` / `useGameSession` flow tests in this directory — happy-DOM +
 * `createRoot`/`act`, deferred react imports, and living under `routes/home/` rather than
 * `lib/encounter/` so its happy-DOM registrator never poisons a later real-ws integration test
 * sharing the `bun test` process), drives a connected → disconnected → connecting → connected
 * sequence WITHOUT ever unmounting, then asserts the fresh authoritative state lands via `snap`
 * (synchronously, no animation queue) — not the diff path, and not stuck showing the pre-drop state.
 *
 * The discriminating assertion: `snap` sets `presentation` to the target state IMMEDIATELY and
 * synchronously; the diff path enqueues animated beats that drain over time. Reading `presentation`
 * right after the reconnect's authoritative update — in the SAME `act()`, no `waitFor`, no animation
 * frame — and finding it *already* deep-equal to the fresh state (with `isAnimating` false) is only
 * possible via `snap`... **PROVIDED the diff path actually has something to animate.**
 *
 * **The trap this file exists to stay out of.** With no Pixi node registered for "atk",
 * `pixiAnimator.ts`'s `move(id, points)` hits its `registry.get(id)` miss and returns
 * `Promise.resolve()` — an INSTANT no-op — so the diff path's queue drains inside the same `act()`
 * too and the final assertion is true on BOTH paths. That is a hollow negative in the "positive
 * assertion" shape (`CLAUDE.md` "Assertion races" §(c), "A POSITIVE assertion can have the same
 * pathology"): the witness passes with the property it claims to guard turned off.
 * `latest.registerNode("atk", ...)` seeds a real (fake) Pixi `Container` in the animator's registry
 * before the reconnect fires, so a diff-path `move()` drives a genuine `runStepAnimation` tween
 * through `requestAnimationFrame` (no ticker is wired in this harness, so the animator falls back to
 * real rAF timing, never a synchronous resolve) — which cannot complete inside the same `act()`.
 * `snap` lands `presentation` on the fresh state synchronously with `isAnimating === false`; the
 * diff path leaves it showing the PRE-reconnect state with `isAnimating === true`. Proven by
 * mutation: patching `const reconnected = false;` into `usePresentationDirector.ts` reds this test.
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";
// `bun test` runs every matched file in ONE process — guard with `isRegistered` exactly like the
// other component-render tests in this suite (a second unconditional `.register()` throws).
// Register/unregister in a MATCHED PAIR — see the `afterAll` at the bottom of this file.
// `register()` is process-global and permanent, and a whole `bun test` shard is ONE process, so an
// unpaired registration hands happy-DOM's `Response`/`fetch`/`WebSocket` to every file that runs
// after this one — which reds any test that re-serves the backend through `Bun.serve`.
// `GmSlots.flow.test.tsx`'s header carries the full mechanism; the pin that enforces the pair is
// `frontend/src/domRealmContainment.pin.test.ts`.
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { Root } from "react-dom/client";
import type { Container } from "pixi.js";
import { squareCell } from "@lancer-vtt/domain";
import type { ConnStatus } from "../../lib/roomWs";

// Deferred exactly like the other component-render tests: react + react-dom/client + the hook
// (which imports react) must load AFTER `GlobalRegistrator.register()` runs.
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { usePresentationDirector } = await import("../../lib/encounter/usePresentationDirector");
type UsePresentationDirectorReturn = ReturnType<typeof usePresentationDirector>;

function mech(id: string, hp: number, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, allegiance: "pc" },
    current: { hp, heat: 0 },
    statuses: [],
    pos,
  };
}

function stateWith(hp: number, pos: Combatant["pos"]): EncounterState {
  const s = emptyEncounter("enc-1", "Fight");
  return { ...s, combatants: { atk: mech("atk", hp, pos) } };
}

const CELL_PX = 40;
const noopPlanMove = () => null;

// A minimal stand-in for a Pixi `Container` — just the fields `pixiAnimator.ts`'s `move`/`tween`
// path reads or writes (`x`/`y`/`alpha`/`destroyed`). Registering ONE of these under the animator's
// node registry is what makes the diff path's `move` beat a genuine (rAF-driven) tween instead of
// the instant `registry.get(id) === undefined` no-op — see the file header for why that distinction
// is what makes this test able to fail at all.
function fakeNode(): Container {
  return { x: 0, y: 0, alpha: 1, destroyed: false } as unknown as Container;
}

// ── harness ─────────────────────────────────────────────────────────────────────────────
let latest: UsePresentationDirectorReturn;
function Harness({ authoritative, connStatus }: { authoritative: EncounterState | null; connStatus: ConnStatus }) {
  const director = usePresentationDirector({ authoritative, latestResolution: null, connStatus }, noopPlanMove, CELL_PX);
  latest = director;
  return null;
}

describe("usePresentationDirector — the disconnected→connected snap edge survives a LIVE mount (reconnect-preserves-the-board)", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  test("a live disconnect→reconnect (no unmount) still snaps to the fresh authoritative state, not a diffed animation", async () => {
    // Before any state — the documented `presentation: null` pre-seed contract.
    await act(async () => {
      root.render(<Harness authoritative={null} connStatus="connecting" />);
    });
    expect(latest.presentation).toBeNull();

    // The welcome seed — connStatus flips to "connected" for the first time (also a `reconnected`
    // edge by this hook's own definition: `prevConn.current !== "connected"`), landing the board.
    const seeded = stateWith(10, squareCell(0, 0));
    await act(async () => {
      root.render(<Harness authoritative={seeded} connStatus="connected" />);
    });
    expect(latest.presentation).toEqual(seeded);
    expect(latest.isAnimating).toBe(false);

    // Seed a real node into the animator's registry for "atk" — without this, the diff path's
    // `move` beat would hit `registry.get(id) === undefined` and resolve INSTANTLY, draining the
    // queue inside the same `act()` and making the diff path indistinguishable from `snap` (see the
    // file header). With a registered node, a diffed move instead drives a genuine rAF tween that
    // cannot complete synchronously — the axis this test actually needs to discriminate on.
    latest.registerNode("atk", fakeNode());

    // A genuine drop — `connStatus` flips away from "connected" while `authoritative` stays
    // whatever `useRoomController`'s retention holds (still `seeded`, unchanged — the whole
    // point of retention). The hook itself must NOT unmount for this test to mean anything;
    // it doesn't (no `root.render(null)` / remount here), matching the real fix.
    await act(async () => {
      root.render(<Harness authoritative={seeded} connStatus="disconnected" />);
    });
    // Nothing changed under a mere disconnect — the retained state renders as-is.
    expect(latest.presentation).toEqual(seeded);

    await act(async () => {
      root.render(<Harness authoritative={seeded} connStatus="connecting" />);
    });
    expect(latest.presentation).toEqual(seeded);

    // The reconnect's fresh welcome: a NEW authoritative state (moved + damaged — content that
    // would visibly differ from a mid-flight diffed animation vs. an immediate snap) arrives in
    // the SAME render as `connStatus` flipping back to "connected".
    const reconnected = stateWith(6, squareCell(3, 2));
    await act(async () => {
      root.render(<Harness authoritative={reconnected} connStatus="connected" />);
    });

    // ── The core assertion: `presentation` is ALREADY the fresh state, read synchronously in the
    // same act with no `waitFor`/animation frame — only `director.snap(...)` does this; the diff
    // path would instead enqueue an animated walk/hp-tick and leave `presentation` at `seeded` (or
    // mid-walk) until the queue drains. ──
    expect(latest.presentation).toEqual(reconnected);
    expect(latest.isAnimating).toBe(false);
  });
});

// The other half of the matched pair — guarded so only the file that registered tears the realm
// down, never one an earlier file is still using.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
