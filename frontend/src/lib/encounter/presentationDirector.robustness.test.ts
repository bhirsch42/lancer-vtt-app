/**
 * `PresentationDirector` robustness tests — the three safety policies, all routed through the ONE
 * `snap` catch-up primitive, proven with a fake (renderer-agnostic) animator so the queue logic is
 * exercised with no real renderer at all.
 *
 * What's pinned:
 *   - **Backpressure** — a backlog whose estimated drain exceeds `LAG_CAP_MS` snaps to current
 *     instead of playing it out; a backlog under the cap plays normally (the cap is the trigger).
 *   - **Skip** — `skip()` snaps to current instantly mid-queue, and `isAnimating` tracks the pump.
 *   - **Invariant safety** — a drained queue that left presentation diverged from authoritative
 *     (a combatant re-targeted mid-beat) snaps to recover AND warns (dev/test only).
 */
import { describe, expect, test, spyOn } from "bun:test";
import {
  LAG_CAP_MS,
  PresentationDirector,
  type BeatDurations,
  type PresentationAnimator,
  type MovePlanner,
} from "./presentationDirector";
import { emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";

// ── fixtures (mirrors presentationDirector.events.test.ts) ──────────────────────────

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

function toHit(attacker: string, target: string, result: "hit" | "miss" | "crit"): ResolvedStep {
  return { op: "to_hit", attacker, target, d20: 12, accuracy: 0, bonus: 3, total: 15, vs: "evasion", defense: 10, result };
}
function dmg(final: number): ResolvedStep {
  return { op: "damage", dtype: "kinetic", dice: [final], bonus: 0, preMitigation: final, ap: false, armor: 0, resisted: false, final, crit: false };
}
function hp(target: string, delta: number): ResolvedStep {
  return { op: "hp_delta", target, delta };
}

/** A fake animator whose `float` BLOCKS until `releaseFloat()` (FIFO) — so a test can hold the pump
 *  mid-queue and inspect / interleave around exactly one in-flight outcome. */
function fakeAnimator() {
  const floatCalls: { id: string; text: string; tone: string }[] = [];
  const pending: (() => void)[] = [];
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float(id, spec) {
      floatCalls.push({ id, text: spec.text, tone: spec.tone });
      return new Promise<void>((r) => pending.push(r));
    },
    projectile: () => Promise.resolve(),
    impact: () => Promise.resolve(),
    techBurst: () => Promise.resolve(),
    shakeAndPulse: () => Promise.resolve(),
    sound: () => {},
    focus() {},
    cancelAll() {
      while (pending.length) pending.shift()!();
    },
  };
  return { anim, floatCalls, releaseFloat: () => pending.shift()?.() };
}

const noPlanner: MovePlanner = () => null;
const flush = () => new Promise((r) => setTimeout(r, 0));

/** An n-target AoE: one hit (`-5`) per target, in order. With `floatMs` durations this is the knob
 *  that drives the backpressure estimate (n × floatMs). */
function aoeSteps(targets: string[]): ResolvedStep[] {
  return targets.flatMap((t) => [toHit("atk", t, "hit"), dmg(5), hp(t, -5)]);
}

// ── 3.1 backpressure ────────────────────────────────────────────────────────────────

describe("PresentationDirector — backpressure (Phase 3.1)", () => {
  // LAG_CAP_MS is deliberately generous (10 minutes — pending real play
  // data), so tripping it needs a correspondingly large nominal cost: floatMs = 200_000 → each attack
  // beat is a nominal 200s; 4 already exceed the cap, 2 sit comfortably under it.
  const slow: BeatDurations = { moveStepMs: 130, flourishMs: 160, floatMs: 200_000, followOnFloatMs: 200_000 };

  test("a backlog whose drain exceeds the lag cap snaps to current instead of playing it out", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner, slow);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" }, t2: { x: 4, y: 0, name: "T2" }, t3: { x: 6, y: 0, name: "T3" }, t4: { x: 8, y: 0, name: "T4" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0, name: "ATKx" }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" }, t3: { x: 6, y: 0, name: "T3x" }, t4: { x: 8, y: 0, name: "T4x" } });
    d.ingestResolution(aoeSteps(["t1", "t2", "t3", "t4"]), target); // 4 × 200_000ms = 800_000ms > 600_000ms cap
    await flush();

    // Snapped on enqueue: not a single outcome floated, presentation jumped straight to current.
    expect(fa.floatCalls).toHaveLength(0);
    expect(d.getSnapshot()).toBe(target);
    expect(d.isAnimating()).toBe(false);
  });

  test("a backlog UNDER the cap plays normally — the cap, not the resolution, is the trigger", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner, slow);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" }, t2: { x: 4, y: 0, name: "T2" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0, name: "ATKx" }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" } });
    d.ingestResolution(aoeSteps(["t1", "t2"]), target); // 2 × 200_000ms = 400_000ms < 600_000ms cap
    await flush();

    // Played, not snapped: the first outcome is in flight and t2 still lags (no jump-to-current).
    expect(fa.floatCalls).toEqual([{ id: "t1", text: "HIT -5", tone: "damage" }]);
    expect(d.isAnimating()).toBe(true);
    expect(d.getSnapshot()).not.toBe(target);
    expect(400_000).toBeLessThan(LAG_CAP_MS); // documents the boundary this case sits under
  });

  test("a follow-on float counts at its compressed pace, not the full float pace (resolution-step-beats Decision 2 B)", async () => {
    // One hit, then a structure loss and two more standing floats on the same target: one full float
    // plus three follow-ons. Counted at the full pace that is 4 × 200_000ms, over the cap; at the
    // follow-on pace it is 200_000ms + 3 × 1ms, under it.
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner, { ...slow, followOnFloatMs: 1 });
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" } });
    const steps: ResolvedStep[] = [
      ...aoeSteps(["t1"]),
      { op: "structure_delta", target: "t1", delta: -1 },
      { op: "table_check", kind: "structure_damage", target: "t1", dice: [6], lowest: 6, ones: 0, row: "Glancing Blow" },
      { op: "stress_delta", target: "t1", delta: -1 },
    ];
    d.ingestResolution(steps, target);
    await flush();

    expect(fa.floatCalls).toEqual([{ id: "t1", text: "HIT -5", tone: "damage" }]);
    expect(d.getSnapshot()).not.toBe(target);
  });
});

// ── 3.2 skip ──────────────────────────────────────────────────────────────────────

describe("PresentationDirector — skip (Phase 3.2)", () => {
  test("skip() snaps to current instantly mid-queue (the one snap primitive, user-triggered)", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner); // default (sub-cap) durations
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" }, t2: { x: 4, y: 0, name: "T2" }, t3: { x: 6, y: 0, name: "T3" } }));
    await flush();
    expect(d.isAnimating()).toBe(false); // nothing queued yet

    const target = stateWith({ atk: { x: 0, y: 0, name: "ATKx" }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" }, t3: { x: 6, y: 0, name: "T3x" } });
    d.ingestResolution(aoeSteps(["t1", "t2", "t3"]), target);
    await flush();
    expect(fa.floatCalls).toHaveLength(1); // mid-queue: only t1's outcome is in flight
    expect(d.isAnimating()).toBe(true);

    d.skip();
    await flush();
    expect(d.getSnapshot()).toBe(target); // jumped to current
    expect(d.isAnimating()).toBe(false); // queue cleared
    expect(fa.floatCalls).toHaveLength(1); // t2 / t3 never floated after the skip
  });

  test("skip() before the first seed is a harmless no-op", () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    expect(() => d.skip()).not.toThrow();
    expect(d.getSnapshot()).toBeNull();
  });
});

// ── 3.3 invariant-violation safety ──────────────────────────────────────────────────

describe("PresentationDirector — invariant safety (Phase 3.3)", () => {
  test("a drained queue that left presentation diverged snaps to recover AND warns", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fa = fakeAnimator();
      const d = new PresentationDirector(fa.anim, noPlanner);
      d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
      await flush();

      // A resolution attacks t1. The beat commits t1 from THIS target, then blocks on its float.
      const target1 = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1-hit" } });
      d.ingestResolution([toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5)], target1);
      await flush();
      expect(fa.floatCalls).toHaveLength(1); // t1's outcome is in flight (committed to target1)

      // While t1's beat is still mid-flight, a FRESH authoritative arrives for t1 (a new value). t1 is
      // pending, so no new beat is synthesized and t1 keeps lagging at target1's value — a real latent
      // divergence the in-flight beat can never reconcile (it already committed the older target).
      const target2 = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1-newer" } });
      d.ingest(target2);

      // The beat finishes → the queue drains → the post-drain assertion catches the mismatch.
      fa.releaseFloat();
      await flush();

      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]![0])).toContain("diverged from authoritative");
      expect(d.getSnapshot()).toBe(target2); // recovered by snapping to the latest authoritative
    } finally {
      warn.mockRestore();
    }
  });

  test("a clean drain neither warns nor snaps (the safety net stays silent in the happy path)", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const fa = fakeAnimator();
      const d = new PresentationDirector(fa.anim, noPlanner);
      d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" }, t2: { x: 4, y: 0, name: "T2" } }));
      await flush();

      const target = stateWith({ atk: { x: 0, y: 0, name: "ATKx" }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" } });
      d.ingestResolution(aoeSteps(["t1", "t2"]), target);
      await flush();
      fa.releaseFloat();
      await flush();
      fa.releaseFloat();
      await flush();

      expect(warn).not.toHaveBeenCalled();
      expect(d.getSnapshot()).toEqual(target); // converged the ordinary way, no recovery snap
    } finally {
      warn.mockRestore();
    }
  });
});
