/**
 * `PresentationDirector` unit tests — the diff-path spine, driven with a fake
 * (renderer-agnostic) animator so the queue/beat logic is proven with no real renderer at all.
 *
 * What's pinned: the seed snaps; a position delta synthesizes a `MoveBeat` that lags presentation
 * during the walk then commits to the target (the queue-empty invariant); an own-move committed
 * optimistically dedupes the echo (no re-walk); a no-path jump blinks instead of walking;
 * non-spatial changes converge immediately; and `snap` aborts a running beat and jumps to current.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import { PresentationDirector, type AnimAnchor, type PresentationAnimator, type MovePlanner } from "./presentationDirector";

/** A test-readable label for an {@link AnimAnchor} — the combatant id, or `cell:x,y` for a bare cell. */
function anchorLabel(a: AnimAnchor): string {
  if (a.kind === "combatant") return a.id;
  return "x" in a.cell ? `cell:${a.cell.x},${a.cell.y}` : "cell:hex";
}

/** Build a minimal encounter state with the named combatants at the given cells (`null` = unplaced). */
function stateWith(combatants: Record<string, { x: number; y: number; name?: string } | null>): EncounterState {
  const base = emptyEncounter("e1", "e1");
  const cs: Record<string, Combatant> = {};
  for (const [id, p] of Object.entries(combatants)) {
    cs[id] = partialCombatant({
      id,
      name: p?.name ?? id,
      pos: p ? squareCell(p.x, p.y) : null,
      base: { size: 1, speed: 4, allegiance: "pc" },
    });
  }
  return { ...base, combatants: cs };
}

/** A fake animator that records calls; `move` blocks until `finishMove()` so a test can inspect the lag. */
function fakeAnimator() {
  const calls: { kind: string; id: string; points?: { x: number; y: number }[] }[] = [];
  let resolveMove: (() => void) | null = null;
  const anim: PresentationAnimator = {
    move(id, points) {
      calls.push({ kind: "move", id, points });
      return new Promise<void>((r) => {
        resolveMove = r;
      });
    },
    blink(id) {
      calls.push({ kind: "blink", id });
      return Promise.resolve();
    },
    fadeIn(id) {
      calls.push({ kind: "fadeIn", id });
      return Promise.resolve();
    },
    fadeOut(id) {
      calls.push({ kind: "fadeOut", id });
      return Promise.resolve();
    },
    float(id) {
      calls.push({ kind: "float", id });
      return Promise.resolve();
    },
    projectile(fromId, to) {
      calls.push({ kind: "projectile", id: `${fromId}->${anchorLabel(to)}` });
      return Promise.resolve();
    },
    impact(at) {
      calls.push({ kind: "impact", id: anchorLabel(at) });
      return Promise.resolve();
    },
    techBurst(at) {
      calls.push({ kind: "techBurst", id: anchorLabel(at) });
      return Promise.resolve();
    },
    shakeAndPulse(id) {
      calls.push({ kind: "shakeAndPulse", id });
      return Promise.resolve();
    },
    sound(cue) {
      calls.push({ kind: "sound", id: cue });
    },
    focus() {},
    cancelAll() {
      calls.push({ kind: "cancel", id: "" });
      resolveMove?.();
      resolveMove = null;
    },
  };
  return { anim, calls, finishMove: () => { resolveMove?.(); resolveMove = null; } };
}

/** A planner that walks (a 2-point path origin→dest) for every move — the "a legal path exists" case. */
const walkPlanner: MovePlanner = (_id, from, to) => {
  if (from === null || to === null || from.grid !== "square" || to.grid !== "square") return null;
  return [
    { x: from.x * 40, y: from.y * 40 },
    { x: to.x * 40, y: to.y * 40 },
  ];
};

/** Let the async pump settle (microtask + macrotask). */
const flush = () => new Promise((r) => setTimeout(r, 0));

const calls = (d: ReturnType<typeof fakeAnimator>["calls"], kind: string) => d.filter((c) => c.kind === kind);

describe("PresentationDirector — diff path (Phase 1)", () => {
  test("the first ingest seeds presentation to authoritative, no beats", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    const s0 = stateWith({ m1: { x: 0, y: 0 } });
    d.ingest(s0);
    await flush();
    expect(d.getSnapshot()).toBe(s0);
    expect(calls(fa.calls, "move")).toHaveLength(0);
  });

  test("a position delta walks: presentation lags during the move, then commits to target", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    const s1 = stateWith({ m1: { x: 2, y: 0 } });
    d.ingest(s1);
    await flush();

    // The walk is in flight: the animator was told to move, and presentation still LAGS at the origin.
    const moveCalls = calls(fa.calls, "move");
    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]!.id).toBe("m1");
    expect(moveCalls[0]!.points).toEqual([{ x: 0, y: 0 }, { x: 80, y: 0 }]);
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(0, 0));

    // The walk settles → presentation commits to the target → queue-empty invariant holds.
    fa.finishMove();
    await flush();
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(2, 0));
    expect(d.getSnapshot()).toEqual(s1);
  });

  test("an optimistically-committed own move dedupes the server echo (no re-walk)", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    // The drag was the animation: commit to presentation, THEN the authoritative echo lands at the same cell.
    d.commitLocalMove("m1", squareCell(2, 0));
    d.ingest(stateWith({ m1: { x: 2, y: 0 } }));
    await flush();

    expect(calls(fa.calls, "move")).toHaveLength(0); // never re-walked
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(2, 0));
  });

  test("a no-path jump blinks instead of walking (teleport / GM-place), never a skip", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, () => null); // planner: no legal path
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    const s1 = stateWith({ m1: { x: 9, y: 9 } });
    d.ingest(s1);
    await flush();

    expect(calls(fa.calls, "move")).toHaveLength(0);
    expect(calls(fa.calls, "blink")).toHaveLength(1);
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(9, 9));
  });

  test("a non-spatial change converges immediately (no beat) while a sibling walks", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0, name: "Alpha" }, m2: { x: 5, y: 5, name: "Bravo" } }));
    await flush();

    // m1 walks; m2 only renames — its new value must show at once (only the walking token lags).
    d.ingest(stateWith({ m1: { x: 1, y: 0, name: "Alpha" }, m2: { x: 5, y: 5, name: "Bravo-2" } }));
    await flush();
    expect(d.getSnapshot()!.combatants.m2!.name).toBe("Bravo-2");
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(0, 0)); // still lagging mid-walk

    fa.finishMove();
    await flush();
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(1, 0));
  });

  test("snap aborts a running beat and jumps presentation to current", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();
    d.ingest(stateWith({ m1: { x: 3, y: 0 } }));
    await flush();
    expect(calls(fa.calls, "move")).toHaveLength(1); // a walk is in flight

    const s2 = stateWith({ m1: { x: 7, y: 7 } });
    d.snap(s2);
    await flush();
    expect(calls(fa.calls, "cancel").length).toBeGreaterThanOrEqual(1);
    expect(d.getSnapshot()).toBe(s2);
    // The aborted beat must NOT have committed its stale target afterward.
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(7, 7));
  });
});
