/**
 * `PresentationDirector.watchSettle`/`noteMoveHeld` unit tests — the drag-ghost teardown seam,
 * driven with the SAME fake (renderer-agnostic) animator
 * pattern as `presentationDirector.test.ts`, no Pixi/React/browser dependency at all.
 *
 * Enumerates every terminal shape `watchSettle`'s doc promises:
 *   (i)   arrival at the drop cell — a queued move beat drains normally.
 *   (ii)  arrival at a server-adjusted cell — same mechanism, a different destination.
 *   (iii) reject / no-walk — no beat is ever queued (no positional delta); settles IMMEDIATELY, inside
 *         the `ingest` call, with no beat to await.
 *   (iv)  token removed mid-pending (a reaction destroys the mover while its move is held) — the
 *         removal itself is terminal; drains through the same pump cleanup as (i)/(ii).
 *   (v)   a pending checkpoint offer (`noteMoveHeld(id, true)`) must NOT settle — and settles once the
 *         hold lifts if nothing else is left pending.
 *
 * The "outstanding for the WHOLE in-flight window" describe block below proves the production
 * wiring (`CombatStage.finishTokenDrag` calls `noteMoveHeld(id, true)` the instant an accepted PLAY
 * drop's move becomes outstanding — covering the ordinary gap between drop and echo, not only a
 * genuine checkpoint hold — see that call site's own doc):
 *   (a) held from the very start (before any diff has arrived) survives an UNRELATED reconcile that
 *       carries no beat for this id — the premature-settle race `sweepImmediateSettles` could
 *       otherwise open is closed.
 *   (b) that same held-from-the-start id still settles correctly once its own move beat drains (the
 *       hold never blocks the REAL walk, only a same-tick no-diff reconcile).
 *   (c) held from the start, then released with nothing ever queued (a genuine server-side reject) —
 *       settles immediately, the strand guard for the reject/no-walk case.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import { PresentationDirector, type PresentationAnimator, type MovePlanner } from "./presentationDirector";

/** Build a minimal encounter state with the named combatants at the given cells (`null` = unplaced). */
function stateWith(combatants: Record<string, { x: number; y: number } | null>): EncounterState {
  const base = emptyEncounter("e1", "e1");
  const cs: Record<string, Combatant> = {};
  for (const [id, p] of Object.entries(combatants)) {
    cs[id] = partialCombatant({
      id,
      name: id,
      pos: p ? squareCell(p.x, p.y) : null,
      base: { size: 1, speed: 4, allegiance: "pc" },
    });
  }
  return { ...base, combatants: cs };
}

/** A fake animator that records calls; `move`/`fadeOut` block until resolved so a test can inspect the lag. */
function fakeAnimator() {
  const calls: { kind: string; id: string }[] = [];
  let resolveMove: (() => void) | null = null;
  let resolveFadeOut: (() => void) | null = null;
  const anim: PresentationAnimator = {
    move(id) {
      calls.push({ kind: "move", id });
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
      return new Promise<void>((r) => {
        resolveFadeOut = r;
      });
    },
    float(id) {
      calls.push({ kind: "float", id });
      return Promise.resolve();
    },
    projectile(fromId) {
      calls.push({ kind: "projectile", id: fromId });
      return Promise.resolve();
    },
    impact() {
      calls.push({ kind: "impact", id: "" });
      return Promise.resolve();
    },
    techBurst() {
      calls.push({ kind: "techBurst", id: "" });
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
      resolveFadeOut?.();
      resolveFadeOut = null;
    },
  };
  return {
    anim,
    calls,
    finishMove: () => {
      resolveMove?.();
      resolveMove = null;
    },
    finishFadeOut: () => {
      resolveFadeOut?.();
      resolveFadeOut = null;
    },
  };
}

/** A planner that walks (a 2-point path origin→dest) for every move — "a legal path exists." */
const walkPlanner: MovePlanner = (_id, from, to) => {
  if (from === null || to === null || from.grid !== "square" || to.grid !== "square") return null;
  return [
    { x: from.x * 40, y: from.y * 40 },
    { x: to.x * 40, y: to.y * 40 },
  ];
};

/** Let the async pump settle (microtask + macrotask). */
const flush = () => new Promise((r) => setTimeout(r, 0));

describe("PresentationDirector.watchSettle — the drag-ghost teardown seam (D2)", () => {
  test("(i) arrival at the drop cell fires settle once the walk beat drains", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });

    d.ingest(stateWith({ m1: { x: 2, y: 0 } })); // the dragged drop cell
    await flush();
    expect(fired).toBe(false); // still walking — must not settle before arrival

    fa.finishMove();
    await flush();
    expect(fired).toBe(true);
  });

  test("(ii) arrival at a server-adjusted cell (different from the dragged drop) still fires settle", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });

    // The server adjusted the destination (e.g. a shorter legal path) to (1,0), not the dragged (2,0).
    d.ingest(stateWith({ m1: { x: 1, y: 0 } }));
    await flush();
    expect(fired).toBe(false);

    fa.finishMove();
    await flush();
    expect(fired).toBe(true);
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(1, 0));
  });

  test("(iii) reject / no-walk settles immediately — no beat is ever queued", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    const s0 = stateWith({ m1: { x: 0, y: 0 } });
    d.ingest(s0);
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });

    // The server echo shows no positional change (a reject, or a no-op resolve) — settles synchronously.
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    expect(fired).toBe(true);
    expect(fa.calls.filter((c) => c.kind === "move")).toHaveLength(0); // never walked
  });

  test("(iv) token removed mid-pending (destroyed while its move is held) settles once the fade drains", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    d.noteMoveHeld("m1", true); // the drop's own move is held pending a checkpoint offer

    // The reaction that resolved the offer destroyed the mover outright — it drops out of authoritative
    // entirely (the held move itself never applies; the RAW checkpoint is atomic-from-`from`). Omitting
    // the key (not `pos: null`) is what makes this a genuine "destroy" beat, not a placement-departure.
    d.ingest(stateWith({}));
    await flush();
    expect(fired).toBe(false); // the destroy beat is queued but hasn't drained yet

    fa.finishFadeOut();
    await flush();
    expect(fired).toBe(true);
    expect(d.getSnapshot()!.combatants.m1).toBeUndefined();
  });

  test("(v) a pending checkpoint offer does NOT settle — until the hold lifts with nothing else pending", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    d.noteMoveHeld("m1", true);

    // While held, the authoritative echo shows no change (the move hasn't applied yet) — must NOT settle.
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    expect(fired).toBe(false);

    // The hold lifts (declined) with the mover left exactly in place — nothing else pending, so this
    // settles the ghost right away rather than waiting on a beat that will never come.
    d.noteMoveHeld("m1", false);
    expect(fired).toBe(true);
  });
});

describe("noteMoveHeld held for the WHOLE in-flight window (Phase 2's sharpened wiring)", () => {
  test("(a) held from the start survives an UNRELATED reconcile with no beat queued for this id", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 5, y: 5 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    // Marked outstanding the INSTANT the drop is accepted client-side — BEFORE m1's own authoritative
    // echo has any chance to have arrived yet — this covers the ordinary in-flight gap, not only a
    // predicted/actual checkpoint hold.
    d.noteMoveHeld("m1", true);

    // An UNRELATED authoritative broadcast lands first (some other combatant moved) — m1 hasn't moved
    // in this snapshot at all. Without the hold, `sweepImmediateSettles` would see no beat queued for
    // m1 and fire the settle a beat early — the exact race the hold closes.
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 6, y: 5 } }));
    await flush();
    expect(fired).toBe(false);

    // A second unrelated reconcile — still must not settle.
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 7, y: 5 } }));
    await flush();
    expect(fired).toBe(false);
  });

  test("(b) held from the start still settles once its own move beat drains (normal arrival)", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 5, y: 5 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    d.noteMoveHeld("m1", true);

    // An unrelated reconcile first (the premature-settle trap from (a)) — must not fire. m2's own
    // move beat plays (and must be drained here, not left blocking the shared serial pump) before
    // moving on to m1's own arrival below.
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 6, y: 5 } }));
    await flush();
    expect(fired).toBe(false);
    fa.finishMove(); // drains m2's unrelated move beat
    await flush();
    expect(fired).toBe(false); // m1 still hasn't moved — must not have settled meanwhile

    // Now m1's own move arrives as a real positional diff — queues a move beat. The still-held flag
    // (production doesn't release it until the settle callback itself fires — see below) must not
    // block the beat from being queued or from eventually settling.
    d.ingest(stateWith({ m1: { x: 2, y: 0 }, m2: { x: 6, y: 5 } }));
    await flush();
    expect(fired).toBe(false); // walking — not yet arrived

    fa.finishMove(); // drains m1's own move beat
    await flush();
    expect(fired).toBe(true);
    expect(d.getSnapshot()!.combatants.m1!.pos).toEqual(squareCell(2, 0));
  });

  test("(d) LINGERING-GHOST/undo strand: a held move reverted by an undo (no positional diff) needs the caller's release", async () => {
    // The bug: a translucent drag ghost lingers on the map at a stale cell after an undo, while the
    // real token sits elsewhere. Root cause reproduced here.
    //
    // A PLAY drop marks the mover held for its whole in-flight window (`noteMoveHeld(id, true)`), and
    // the real token's presentation pos never optimistically moves, so it sits at the ORIGIN. When
    // an UNDO reverts the move, its authoritative broadcast reconciles the mover BACK at that same
    // origin — a ZERO positional diff. To the Director this is byte-identical to the ordinary in-flight
    // gap (test (a)) and a genuine checkpoint hold (test (v)): held + no diff + no beat. The Director
    // CANNOT tell "reverted, nothing more coming" from "still coming", so it correctly keeps the ghost
    // held — and without an external signal the ghost strands forever.
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    d.noteMoveHeld("m1", true); // the drop's in-flight window opens; ghost sits at the drop cell

    // The undo lands as a plain reconcile leaving m1 at its origin — no diff, no beat. Inherent strand:
    // the Director must NOT settle here (doing so would reopen the premature-settle race of test (a)).
    d.ingest(stateWith({ m1: { x: 0, y: 0 } }));
    await flush();
    expect(fired).toBe(false); // stranded at the Director — exactly why the caller-side guard is required

    // The fix: `CombatApp` bumps `undoRedoSeq` on every local undo/redo, and `CombatStage`'s strand
    // guard releases every outstanding ghost via `noteMoveHeld(id, false)` (peer to its `moveRejectionSeq`
    // guard). Releasing a held id that has nothing pending fires its settle right away — the ghost clears.
    d.noteMoveHeld("m1", false);
    expect(fired).toBe(true);
  });

  test("(c) held from the start, then released by a genuine reject with nothing ever queued — settles immediately (no strand)", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, walkPlanner);
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 5, y: 5 } }));
    await flush();

    let fired = false;
    d.watchSettle("m1", () => {
      fired = true;
    });
    d.noteMoveHeld("m1", true);

    // An unrelated reconcile while held — must not fire (same premature-settle guard as (a)).
    d.ingest(stateWith({ m1: { x: 0, y: 0 }, m2: { x: 6, y: 5 } }));
    await flush();
    expect(fired).toBe(false);

    // The server rejected the move outright (`encounter_command_rejected` — no broadcast at all, so
    // no `ingest` will ever run naming m1's move). The production strand guard (`CombatStage`'s
    // `moveRejectionSeq` effect) calls `noteMoveHeld(id, false)` directly for exactly this case —
    // nothing is (and never will be) pending for m1, so this must settle right here, synchronously.
    d.noteMoveHeld("m1", false);
    expect(fired).toBe(true);
    expect(fa.calls.filter((c) => c.kind === "move" && c.id === "m1")).toHaveLength(0); // m1 never walked
  });
});
