/**
 * `PresentationDirector` event-path tests — the beat compiler
 * + the serial float queue, driven with a fake (renderer-agnostic) animator so the ordering logic is
 * proven with no real renderer at all.
 *
 * The headline proof: an AoE / multi-target resolution floats
 * each target's `-N` / status above ITS token **in recorded order, one at a time** — a miss reads
 * `MISS` with no HP change, an outcome a diff could never produce (the dice/MISS aren't in state).
 * What's pinned: `compileResolution` groups a step-run into the right coarse beat; the pump plays
 * those beats serially (only one float in flight, in order); each beat commits its target from the
 * authoritative state when it plays (lag-until-beat); and the queue-empty invariant holds after the
 * resolution drains. A kill compiles to attack-then-destroyed; a standalone status to a StatusBeat.
 */
import { describe, expect, test } from "bun:test";
import {
  compileResolution,
  withDiceGate,
  PresentationDirector,
  type AnimAnchor,
  type PresentationAnimator,
  type MovePlanner,
  type SfxCue,
} from "./presentationDirector";
import { applyResolved, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";
import {
  REAL_BOMBARD_STEPS,
  REAL_BURN_ATTACK_STEPS,
  REAL_CONCUSSION_STEPS,
  REAL_CPJ_DECLINED_STEPS,
  REAL_CPJ_FAILED_STEPS,
  REAL_CPJ_SUCCESS_STEPS,
  REAL_DESTRUCTION_STEPS,
  REAL_MORTAR_BLAST_STEPS,
  REAL_MORTAR_STRUCTURE_STEPS,
  REAL_OVERHEAT_CASCADE_STEPS,
  REAL_STRUCTURING_HIT_STEPS,
  REAL_SYSTEM_TRAUMA_STEPS,
  REAL_TALENT_SAVE_PASS_STEPS,
} from "../../../../packages/rules/src/encounter/narrate/narrate.fixtures";
import { HEADLESS_CAPTURES } from "../../../../packages/rules/src/encounter/narrate/headless.fixtures";

/** A test-readable label for an {@link AnimAnchor} — the combatant id, or `cell:x,y` for a bare cell
 *  (the shared AoE beat). */
function anchorLabel(a: AnimAnchor): string {
  if (a.kind === "combatant") return a.id;
  return "x" in a.cell ? `cell:${a.cell.x},${a.cell.y}` : "cell:hex";
}

// ── fixtures ──────────────────────────────────────────────────────────────────────

/** Build a minimal encounter state with the named combatants at the given cells (`null` = unplaced).
 *  Each carries mech-shaped tracks so a recorded step list can be folded onto it with `applyResolved`. */
function stateWith(combatants: Record<string, { x: number; y: number; name?: string } | null>): EncounterState {
  const base = emptyEncounter("e1", "e1");
  const cs: Record<string, Combatant> = {};
  for (const [id, p] of Object.entries(combatants)) {
    cs[id] = partialCombatant({
      id,
      name: p?.name ?? id,
      pos: p ? squareCell(p.x, p.y) : null,
      base: { size: 1, speed: 4, allegiance: "pc", maxHp: 12, maxStructure: 4, maxStress: 4, maxHeat: 8 },
      current: { hp: 12, structure: 4, stress: 4, heat: 0, burn: 0, resources: {}, affordanceState: {} },
      statuses: [],
    });
  }
  return { ...base, combatants: cs };
}

// ── step builders (minimal valid recorded steps) ────────────────────────────────────

/** A Missile Launcher's fx (Launcher, Seeking, Blast 1). */
const BLAST_MISSILE_FX = { family: "missile", area: { kind: "blast", size: 1 }, palette: "explosive" } as const;

function toHit(attacker: string, target: string, result: "hit" | "miss" | "crit"): ResolvedStep {
  return { op: "to_hit", attacker, target, d20: 12, accuracy: 0, bonus: 3, total: 15, vs: "evasion", defense: 10, result };
}
/** A tech attack's to-hit (Invade) — checked `vs: "edef"`, same as
 *  an ordinary Smart weapon; the beat compiler tells them apart by whether the run rolls `damage`. */
function techToHit(attacker: string, target: string, result: "hit" | "miss" | "crit"): ResolvedStep {
  return { op: "to_hit", attacker, target, d20: 12, accuracy: 0, bonus: 3, total: 15, vs: "edef", defense: 10, result };
}
/** A Smart-weapon to-hit (`tg_smart`) — ALSO checked `vs: "edef"`, but (unlike a tech attack) still
 *  rolls real `damage` in its run; the negative-control fixture for `isTechAttack`'s over-fire guard. */
function smartToHit(attacker: string, target: string, result: "hit" | "miss" | "crit"): ResolvedStep {
  return { op: "to_hit", attacker, target, d20: 12, accuracy: 0, bonus: 3, total: 15, vs: "edef", defense: 10, result };
}
function dmg(final: number): ResolvedStep {
  return { op: "damage", dtype: "kinetic", dice: [final], bonus: 0, preMitigation: final, ap: false, armor: 0, resisted: false, final, crit: false };
}
function hp(target: string, delta: number): ResolvedStep {
  return { op: "hp_delta", target, delta };
}
function destroyStep(target: string): ResolvedStep {
  return { op: "destroy", target, destroyed: true };
}
function statusAdd(target: string, status: string): ResolvedStep {
  return { op: "status_add", target, status };
}
/** A tech-caused status add (Lock On / Bolster, via `resolveActivate`'s `TECH_ACTIVATE_IDS` —
 *  — carries `cause: "tech"`, the no-roll quick-tech burst signal. */
function techStatusAdd(target: string, status: string): ResolvedStep {
  return { op: "status_add", target, status, cause: "tech" };
}
/** Scan's reveal step — the only emitter of `disclosure_set` in
 *  this codebase, so the op itself is the tech signal (no `cause` field exists on this step). */
function disclosureSet(target: string): ResolvedStep {
  return { op: "disclosure_set", target, disclosure: "full", prev: undefined };
}
function structureDelta(target: string, delta: number): ResolvedStep {
  return { op: "structure_delta", target, delta };
}
function forcedMove(target: string, from: { x: number; y: number }, to: { x: number; y: number }): ResolvedStep {
  return { op: "forced_move", target, from: squareCell(from.x, from.y), to: squareCell(to.x, to.y), distance: 1 };
}

/** A fake animator recording every float call; each `float` BLOCKS until `releaseFloat()` (FIFO),
 *  so a test can assert exactly one outcome is in flight at a time and in recorded order. */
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
    // Projectile + impact beats resolve immediately in this fake (the AoE/ordering tests below assert
    // on the FLOAT queue's one-at-a-time pacing, not the travel/burst flourishes) — see
    // `fakeBlockingAnimator` for the dedicated projectile→impact→outcome sequencing proof.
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

/**
 * A fake animator where `projectile`, `impact` AND `float` all block until released (FIFO, shared
 * queue — the serial pump only ever has one beat in flight, so one queue orders every call kind
 * together). Used by the projectile→impact→outcome sequencing proof: it lets a test observe that each
 * beat's `Promise` resolves — and is recorded as DONE — before the next beat ever fires its call
 * before the next beat ever fires its call.
 */
function fakeBlockingAnimator() {
  const calls: { kind: "projectile" | "impact" | "float"; id: string }[] = [];
  const pending: (() => void)[] = [];
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float(id) {
      calls.push({ kind: "float", id });
      return new Promise<void>((r) => pending.push(r));
    },
    projectile(_fromId, to) {
      calls.push({ kind: "projectile", id: anchorLabel(to) });
      return new Promise<void>((r) => pending.push(r));
    },
    impact(at) {
      calls.push({ kind: "impact", id: anchorLabel(at) });
      return new Promise<void>((r) => pending.push(r));
    },
    // Not exercised by this fake's tests (no tech beats in the projectile→impact→outcome sequencing
    // proof) — resolves immediately, same non-blocking treatment as `shakeAndPulse` below.
    techBurst: () => Promise.resolve(),
    // Resolves immediately (does NOT join the blocking FIFO): the sequencing proof asserts the
    // projectile→impact→float ORDER; the attack beat's concurrent shake/pulse is a separate concern
    // pinned by `fakeShakeAnimator` below, and blocking it here would perturb this ordering assertion.
    shakeAndPulse: () => Promise.resolve(),
    sound: () => {},
    focus() {},
    cancelAll() {
      while (pending.length) pending.shift()!();
    },
  };
  return { anim, calls, release: () => pending.shift()?.() };
}

/**
 * A fake animator that RECORDS every `shakeAndPulse` and `float` target plus every `sound` cue (all
 * resolve immediately / return `void`) — the proof that the hit-only punch fires on an `attack` beat
 * and NEVER on a `miss`/`destroyed`, and that the `impact` beat asks for the `"impact"` cue while a
 * whiff asks for `"miss"`. The recording spy is the testable (non-audio) half of the visual/audio
 * pass.
 */
function fakeShakeAnimator() {
  const shakeCalls: string[] = [];
  const floatCalls: string[] = [];
  const soundCalls: SfxCue[] = [];
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float(id) {
      floatCalls.push(id);
      return Promise.resolve();
    },
    projectile: () => Promise.resolve(),
    impact: () => Promise.resolve(),
    techBurst: () => Promise.resolve(),
    shakeAndPulse(id) {
      shakeCalls.push(id);
      return Promise.resolve();
    },
    sound(cue) {
      soundCalls.push(cue);
    },
    focus: () => {},
    cancelAll: () => {},
  };
  return { anim, shakeCalls, floatCalls, soundCalls };
}

const noPlanner: MovePlanner = () => null;
const flush = () => new Promise((r) => setTimeout(r, 0));

// ── the compiler ────────────────────────────────────────────────────────────────────

describe("compileResolution — record fine, render coarse", () => {
  test("a fan of single-target runs compiles to one run per target in recorded order (projectile+impact+attack on a hit, projectile+impact+miss on a whiff)", () => {
    const steps = [
      toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5),
      toHit("atk", "t2", "hit"), dmg(3), hp("t2", -3),
      toHit("atk", "t3", "miss"),
    ];
    const beats = compileResolution(steps);
    // Every run flies (projectile), plays its outcome where it lands (impact: the family's hit or its
    // whiff), then floats it (attack / miss).
    expect(beats.map((b) => b.kind)).toEqual([
      "projectile", "impact", "attack",
      "projectile", "impact", "attack",
      "projectile", "impact", "miss",
    ]);
    expect(beats.map((b) => b.id)).toEqual(["t1", "t1", "t1", "t2", "t2", "t2", "t3", "t3", "t3"]);
    expect(beats.map((b) => ("float" in b ? b.float?.text : null))).toEqual([null, null, "HIT -5", null, null, "HIT -3", null, null, "MISS"]);
    expect(beats.flatMap((b) => (b.kind === "impact" ? [b.spec.outcome] : []))).toEqual(["hit", "hit", "miss"]);
  });

  test("a killing blow compiles to projectile, impact, attack, THEN destroyed (the destroy breaks the attack run)", () => {
    const beats = compileResolution([toHit("atk", "t1", "hit"), dmg(8), hp("t1", -8), destroyStep("t1")]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "destroyed"]);
    expect(beats.map((b) => ("float" in b ? b.float?.text : null))).toEqual([null, null, "HIT -8", "DESTROYED"]);
  });

  test("a Ram's knockback compiles to a forced_move SLIDE beat (baked from/to), not a silent commit (station-1 finding #6)", () => {
    // A Ram: hit + Prone + a 1-space push. The push used to fold into the attack run / land as a silent
    // `commit` beat — the token's state moved but no slide ever animated. It must now compile to a
    // `forced_move` beat carrying the step's OWN from/to cells, sequenced after the hit's outcome.
    const beats = compileResolution([
      toHit("atk", "t1", "hit"),
      statusAdd("t1", "PRONE"),
      forcedMove("t1", { x: 2, y: 0 }, { x: 3, y: 0 }),
    ]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status", "forced_move"]);
    const slide = beats.find((b) => b.kind === "forced_move")!;
    expect(slide).toMatchObject({ kind: "forced_move", id: "t1", from: squareCell(2, 0), to: squareCell(3, 0) });
  });

  test("a no-op displacement (to === from) stays a silent commit, never a zero-length slide", () => {
    const beats = compileResolution([toHit("atk", "t1", "hit"), forcedMove("t1", { x: 2, y: 0 }, { x: 2, y: 0 })]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "commit"]);
  });

  test("a standalone status resolution compiles to a StatusBeat floating the name", () => {
    const beats = compileResolution([statusAdd("t1", "Lock On")]);
    expect(beats).toHaveLength(1);
    expect(beats[0]!.kind).toBe("status");
    expect("float" in beats[0]! ? beats[0]!.float?.text : null).toBe("+Lock On");
  });

  test("a hit that deals no recorded HP swing still floats (HP-only outcomes a diff can't see)", () => {
    // A crit that floored the target's HP (no hp_delta) — the event path still renders a beat;
    // there is nothing in STATE for a diff to animate.
    const beats = compileResolution([toHit("atk", "t1", "crit"), dmg(4)]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack"]);
    expect("float" in beats[2]! ? beats[2]!.float?.text : null).toBe("CRIT -4");
  });

  test("an AoE (areaOrigin set) compiles to ONE shared travel and Blast detonation, then each target's outcome — no per-target travel, even past 3 targets", () => {
    // A missile launcher catching 5 targets — the case that used to blow the backpressure cap when
    // every target queued its own travel.
    const blast = (st: ResolvedStep): ResolvedStep => ({ ...st, fx: BLAST_MISSILE_FX }) as ResolvedStep;
    const steps = [
      blast(toHit("atk", "t1", "hit")), dmg(5), hp("t1", -5),
      blast(toHit("atk", "t2", "hit")), dmg(3), hp("t2", -3),
      blast(toHit("atk", "t3", "miss")),
      blast(toHit("atk", "t4", "hit")), dmg(2), hp("t4", -2),
      blast(toHit("atk", "t5", "miss")),
    ];
    const beats = compileResolution(steps, squareCell(4, 4));
    expect(beats.map((b) => b.kind)).toEqual([
      "projectile", "impact", // ONE shared travel and detonation, ahead of every target's own outcome
      "impact", "attack", "impact", "attack", "impact", "miss", "impact", "attack", "impact", "miss",
    ]);
    // The shared beats key on the ATTACKER's id (never a target's) and anchor to the origin cell. The
    // travel flies at every caught target (a missile family flies one each).
    expect(beats[0]).toMatchObject({ kind: "projectile", id: "atk", from: "atk", to: { kind: "cell", cell: squareCell(4, 4) }, travel: { fx: BLAST_MISSILE_FX, targets: ["t1", "t2", "t3", "t4", "t5"] } });
    expect(beats[1]).toMatchObject({ kind: "impact", id: "atk", at: { kind: "cell", cell: squareCell(4, 4) }, spec: { outcome: "land" } });
    // Each target's outcome keys on its own id, in recorded order, as an area outcome.
    const outcomes = beats.slice(2).filter((b) => b.kind === "impact");
    expect(outcomes.map((b) => b.id)).toEqual(["t1", "t2", "t3", "t4", "t5"]);
    expect(outcomes.map((b) => (b.kind === "impact" ? [b.spec.outcome, b.spec.area] : null))).toEqual([["hit", true], ["hit", true], ["miss", true], ["hit", true], ["miss", true]]);
    expect(beats.slice(2).flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["HIT -5", "HIT -3", "MISS", "HIT -2", "MISS"]);
  });

  test("an AoE whose template is not a Blast (a Line, a Cone) travels once but detonates nothing before the dice", () => {
    const line = (st: ResolvedStep): ResolvedStep => ({ ...st, fx: { family: "beam", area: { kind: "line", size: 5 }, palette: "energy" } }) as ResolvedStep;
    const beats = compileResolution([line(toHit("atk", "t1", "hit")), dmg(4), hp("t1", -4), line(toHit("atk", "t2", "miss"))], squareCell(5, 0));
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "impact", "miss"]);
    expect(beats.some((b) => b.kind === "impact" && b.spec.outcome === "land")).toBe(false);
  });

  test("a structure-overflow hit floats the DAMAGE DEALT (never a heal), plus its own -1 STRUCTURE — not the net HP swing", () => {
    // The reported bug's scenario: a mech at 3 HP takes 9 damage, loses a Structure, and the cascade
    // RESETS its HP up to (say) 6 remaining. The cascade's step order (resolve/damage.ts + tables.ts):
    //   to_hit, damage(9), hp_delta(-3 to floor), structure_delta(-1), hp_delta(+6 reset-to-full)
    // The old code summed every hp_delta in the run → +3 net → floated "+6"/"+3" as a HEAL. The fix:
    // the recorded damage (9) wins → "HIT -9"; the structure loss gets its OWN "-1 STRUCTURE" float; and
    // the reset hp_delta lands as a silent commit, NEVER a bogus heal.
    const beats = compileResolution([
      toHit("atk", "t1", "hit"), dmg(9), hp("t1", -3), structureDelta("t1", -1), hp("t1", 6),
    ]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status", "commit"]);
    expect(beats.map((b) => ("float" in b ? b.float?.text ?? null : null))).toEqual([null, null, "HIT -9", "-1 STRUCTURE", null]);
    // Crucially: no float is a positive/heal number, and the attack float carries the "damage" tone.
    expect(beats.map((b) => ("float" in b ? b.float?.tone ?? null : null))).toEqual([null, null, "damage", "status", null]);
    const floated = beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []));
    expect(floated.some((t) => t.startsWith("+"))).toBe(false);
  });

  test("a massive overflow (two Structure losses in one hit) floats the full damage once and one -1 STRUCTURE per loss", () => {
    // A big-overflow cascade loops: each pass floors HP, loses a structure, resets. The single `damage`
    // step (full amount) precedes both losses, so the attack float shows the whole hit once, and each
    // structure_delta gets its own float; the reset hp_deltas commit silently.
    const beats = compileResolution([
      toHit("atk", "t1", "hit"), dmg(25),
      hp("t1", -5), structureDelta("t1", -1), hp("t1", 10),
      hp("t1", -10), structureDelta("t1", -1), hp("t1", 10),
    ]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status", "commit", "commit", "status", "commit"]);
    expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["HIT -25", "-1 STRUCTURE", "-1 STRUCTURE"]);
  });

  test("a single-target attack is unaffected by areaOrigin being absent (the AoE branch never fires)", () => {
    // Sanity twin of the very first test above, pinning that omitting `areaOrigin` (every
    // single-target call site) keeps the pre-Phase-4 per-target projectile/impact shape.
    const beats = compileResolution([toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5)]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack"]);
    expect(beats.map((b) => b.id)).toEqual(["t1", "t1", "t1"]);
  });

  // ── mine bursts (`mine-detonation-board-feedback`) ─────────────────────────────────────────────
  //
  // `resolveMineDetonation` (`packages/rules/src/encounter/mine.ts`) never emits a `to_hit` step, so
  // `attackFloat` never engages. Before this fix every victim's `hp_delta` fell to the silent
  // `commit` catch-all and a mine going off floated nothing on COMBAT.app. A `mine_detonation`
  // resolution now floats each victim's recorded HP loss over that victim, after that victim's save
  // verdict (`resolution-step-beats` 2.1); the shared `damage` step (the pre-save roll) still
  // commits silently.
  function mineDamageStep(dice: number[]): ResolvedStep {
    const final = dice.reduce((a, b) => a + b, 0);
    return { op: "damage", dtype: "explosive", dice, bonus: 0, preMitigation: final, ap: false, armor: 0, resisted: false, final, crit: false };
  }
  function mineSave(actor: string, result: "pass" | "fail"): ResolvedStep {
    const d20 = result === "pass" ? 18 : 3;
    return { op: "save", actor, against: "agility", d20, accuracy: 0, bonus: 0, total: d20, dc: 10, result };
  }

  test("a multi-target dice-damage mine burst floats each victim's OWN HP loss over that victim (the halved pass included), not the shared roll", () => {
    // Mirrors resolveMineDetonation's real emitted shape for a 2d6 HEX mine hitting two targets,
    // one failing its save (full damage) and one passing (halved) — the same dice/deltas
    // `mine.test.ts` pins at the rules tier (dice:[3,4], hp_delta -7 then -4).
    const steps: ResolvedStep[] = [
      { op: "concealed_set", target: "mine1", concealed: false, prev: true },
      mineDamageStep([3, 4]),
      mineSave("A", "fail"), hp("A", -7),
      mineSave("B", "pass"), hp("B", -4),
    ];
    const beats = compileResolution(steps, undefined, "mine_detonation");
    expect(beats.map((b) => b.kind)).toEqual(["commit", "commit", "status", "attack", "status", "attack"]);
    expect(beats.flatMap((b) => ("float" in b && b.float ? [{ id: b.id, ...b.float }] : []))).toEqual([
      { id: "A", text: "AGILITY SAVE: FAIL", tone: "verdict" },
      { id: "A", text: "-7", tone: "damage", followOn: true },
      { id: "B", text: "AGILITY SAVE: PASS", tone: "verdict" },
      { id: "B", text: "-4", tone: "damage", followOn: true },
    ]);
  });

  test("a single-target flat-damage mine (no `damage` step — e.g. Thermite Charge) floats its victim's loss too", () => {
    const steps: ResolvedStep[] = [mineSave("A", "fail"), hp("A", -3)];
    const beats = compileResolution(steps, undefined, "mine_detonation");
    expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["AGILITY SAVE: FAIL", "-3"]);
  });

  test("a mine burst that overflows a victim's HP floats the loss and the Structure, never the reset as a heal", () => {
    const steps: ResolvedStep[] = [mineSave("A", "fail"), hp("A", -2), structureDelta("A", -1), hp("A", 10)];
    const beats = compileResolution(steps, undefined, "mine_detonation");
    expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["AGILITY SAVE: FAIL", "-2", "-1 STRUCTURE"]);
  });

  test("the same bare save + hp_delta shape under any OTHER kind (a burn tick, a dangerous-terrain check) floats the save, then the loss", () => {
    const steps: ResolvedStep[] = [mineSave("A", "fail"), hp("A", -3)];
    for (const kind of [undefined, "burn_tick", "action"]) {
      const beats = compileResolution(steps, undefined, kind);
      expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["AGILITY SAVE: FAIL", "-3"]);
    }
  });

  test("outside a mine, HP lost by a unit that has not saved still commits silently", () => {
    const beats = compileResolution([mineSave("A", "fail"), hp("B", -3)], undefined, "action");
    expect(beats.map((b) => b.kind)).toEqual(["status", "commit"]);
  });

  test("a save, then a structure cascade on the same unit: the HP left over after the reset never floats as fresh damage", () => {
    const beats = compileResolution([mineSave("A", "fail"), hp("A", -2), structureDelta("A", -1), hp("A", 10), hp("A", -1)], undefined, "action");
    expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["AGILITY SAVE: FAIL", "-2", "-1 STRUCTURE"]);
  });

  // ── quick-tech VFX ─────────────────────────────────────────────────────────────────────────────

  test("REGRESSION: a tech attack (Invade) with no recorded fx streams a glyph, never a ballistic tracer (the Invade-flies-a-bullet fix)", () => {
    // `vs: "edef"` + no `damage` step in the run is the tech signal for a record without `fx` — this
    // fixture has no Smart weapon's real damage roll.
    const beats = compileResolution([techToHit("atk", "t1", "hit"), statusAdd("t1", "FRAGMENT SIGNAL")]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status"]);
    expect(beats.map((b) => b.id)).toEqual(["t1", "t1", "t1", "t1"]);
    expect(beats[0]).toMatchObject({ travel: { fx: { family: "glyph" } } });
    expect(beats[1]).toMatchObject({ spec: { fx: { family: "glyph" }, outcome: "hit" } });
  });

  test("a tech attack (Invade) MISS streams its glyphs too: travel is the same whatever the outcome", () => {
    const beats = compileResolution([techToHit("atk", "t1", "miss")]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "miss"]);
    expect(beats[1]).toMatchObject({ spec: { fx: { family: "glyph" }, outcome: "miss" } });
  });

  test("a Smart weapon (also vs: edef) is NOT mistaken for a tech attack — it still rolls damage, so it flies the default tracer", () => {
    // The negative control: `vs === 'edef'` alone is not the tech signal (a Smart-tagged weapon
    // checks E-DEFENSE too) — the run's `damage` step is what tells them apart.
    const beats = compileResolution([smartToHit("atk", "t1", "hit"), dmg(6), hp("t1", -6)]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack"]);
    expect(beats[0]).toMatchObject({ travel: { fx: { family: "tracer" } } });
  });

  test("a `kind` other than \"attack\" suppresses the tech fallback even if a step coincidentally matched (defensive scope)", () => {
    const beats = compileResolution([techToHit("atk", "t1", "hit"), statusAdd("t1", "X")], undefined, "burn_tick");
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status"]);
    expect(beats[0]).toMatchObject({ travel: { fx: { family: "tracer" } } });
  });

  test("a recorded fx wins over the fallback: the step's own family, area and palette travel to the animator", () => {
    const fx = { family: "swarm", palette: "burn", smart: true } as const;
    const beats = compileResolution([{ ...toHit("atk", "t1", "crit"), fx } as ResolvedStep, dmg(6), hp("t1", -6)]);
    expect(beats[0]).toMatchObject({ kind: "projectile", travel: { fx, targets: ["t1"] } });
    expect(beats[1]).toMatchObject({ kind: "impact", spec: { fx, from: "atk", outcome: "crit" } });
    // A crit doubles the target's shake.
    expect(beats[2]).toMatchObject({ kind: "attack", punch: 2 });
  });

  test("a non-weapon area action's saves (a Frag Grenade) throw once from the thrower to its site and detonate there, before the save floats", () => {
    const fx = { family: "lobbed", area: { kind: "blast", size: 1 }, palette: "explosive", source: "atk", site: squareCell(4, 0) } as const;
    const save = (actor: string, result: "pass" | "fail"): ResolvedStep => ({ op: "save", actor, against: "agility", d20: result === "pass" ? 15 : 2, accuracy: 0, bonus: 0, total: result === "pass" ? 15 : 2, dc: 10, result, fx });
    const beats = compileResolution([save("t1", "fail"), dmg(2), hp("t1", -2), save("t2", "pass")], undefined, "action");
    expect(beats.slice(0, 2)).toMatchObject([
      { kind: "projectile", id: "atk", from: "atk", to: { kind: "cell", cell: squareCell(4, 0) }, travel: { fx: { family: "lobbed", area: { kind: "blast", size: 1 } }, targets: ["t1", "t2"] } },
      { kind: "impact", id: "atk", at: { kind: "cell", cell: squareCell(4, 0) }, spec: { outcome: "land" } },
    ]);
    // One throw for the whole action, however many saves it forced.
    expect(beats.filter((b) => b.kind === "projectile")).toHaveLength(1);
    expect(beats.flatMap((b) => ("float" in b && b.float ? [b.float.text] : []))).toEqual(["AGILITY SAVE: FAIL", "-2", "AGILITY SAVE: PASS"]);
  });

  test("a no-roll quick-tech status (Lock On / Bolster — cause: 'tech') ADDS a tech_burst beat alongside its existing status float", () => {
    const beats = compileResolution([techStatusAdd("t1", "Lock On")]);
    expect(beats.map((b) => b.kind)).toEqual(["tech_burst", "status"]);
    expect(beats.map((b) => b.id)).toEqual(["t1", "t1"]);
    expect("float" in beats[1]! ? beats[1]!.float?.text : null).toBe("+Lock On");
  });

  test("an ordinary (non-tech) status add — no `cause` — gets NO tech_burst, unchanged from before Phase 3", () => {
    const beats = compileResolution([statusAdd("t1", "Prone")]);
    expect(beats.map((b) => b.kind)).toEqual(["status"]);
  });

  test("Scan's disclosure_set ADDS a tech_burst beat even though it floats nothing today", () => {
    const beats = compileResolution([disclosureSet("t1")]);
    expect(beats.map((b) => b.kind)).toEqual(["tech_burst", "commit"]);
    expect(beats.map((b) => b.id)).toEqual(["t1", "t1"]);
  });

  test("`kind: \"action\"` is compatible with (never suppresses) the no-roll quick-tech burst", () => {
    const beats = compileResolution([techStatusAdd("t1", "Bolster")], undefined, "action");
    expect(beats.map((b) => b.kind)).toEqual(["tech_burst", "status"]);
  });
});

// ── the serial float queue (the headline AoE proof) ──────────────────────────────────

describe("PresentationDirector — event path (Phase 2)", () => {
  test("an AoE floats each target one at a time, in recorded order, then the invariant holds", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);

    // Seed presentation (the first ingest snaps).
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" }, t2: { x: 4, y: 0, name: "T2" }, t3: { x: 6, y: 0, name: "T3" }, by: { x: 8, y: 0, name: "By" } }));
    await flush();

    // The resolution-bearing authoritative state: the three targets keep their cells, but every
    // combatant's name is bumped (a stand-in for the HP/status the steps change) so we can SEE which
    // combatants have converged. The bystander `by` is NOT touched by any step.
    const target = stateWith({ atk: { x: 0, y: 0, name: "ATKx" }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" }, t3: { x: 6, y: 0, name: "T3x" }, by: { x: 8, y: 0, name: "Byx" } });
    const steps = [
      toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5),
      toHit("atk", "t2", "hit"), dmg(3), hp("t2", -3),
      toHit("atk", "t3", "miss"),
    ];
    d.ingestResolution(steps, target);
    await flush();

    // The bystander (no beat owns it) converged immediately; the first outcome is in flight ALONE.
    expect(d.getSnapshot()!.combatants.by!.name).toBe("Byx");
    expect(fa.floatCalls).toEqual([{ id: "t1", text: "HIT -5", tone: "damage" }]);
    // t1's beat committed it from target the moment it played; t2/t3 still lag (their beats haven't run).
    expect(d.getSnapshot()!.combatants.t1!.name).toBe("T1x");
    expect(d.getSnapshot()!.combatants.t2!.name).toBe("T2");
    expect(d.getSnapshot()!.combatants.t3!.name).toBe("T3");

    fa.releaseFloat();
    await flush();
    expect(fa.floatCalls).toEqual([
      { id: "t1", text: "HIT -5", tone: "damage" },
      { id: "t2", text: "HIT -3", tone: "damage" },
    ]);
    expect(d.getSnapshot()!.combatants.t2!.name).toBe("T2x");
    expect(d.getSnapshot()!.combatants.t3!.name).toBe("T3"); // still lagging

    fa.releaseFloat();
    await flush();
    expect(fa.floatCalls[2]).toEqual({ id: "t3", text: "MISS", tone: "miss" });

    fa.releaseFloat();
    await flush();
    // The queue drained → presentation === authoritative (the invariant), the literal identity.
    expect(d.getSnapshot()).toEqual(target);
  });

  test("a Ram knockback ANIMATES a slide from the old cell to the new one, then converges (station-1 finding #6)", async () => {
    // Regression for the live-world bug: the server moved the rammed token but the canvas never did,
    // because the `forced_move` step landed as a silent commit (no `animator.move`). Now it slides.
    const moveCalls: { id: string; points: unknown[] }[] = [];
    const anim: PresentationAnimator = {
      move: (id, points) => { moveCalls.push({ id, points }); return Promise.resolve(); },
      blink: () => Promise.resolve(), fadeIn: () => Promise.resolve(), fadeOut: () => Promise.resolve(),
      float: () => Promise.resolve(), projectile: () => Promise.resolve(), impact: () => Promise.resolve(),
      techBurst: () => Promise.resolve(),
      shakeAndPulse: () => Promise.resolve(), sound: () => {}, focus: () => {}, cancelAll: () => {},
    };
    // A planner that yields a real 2-point route (the exact pixel geometry is the animator's concern;
    // what matters here is that `animator.move` fires at all — it never used to for a knockback).
    const planner: MovePlanner = () => [{ x: 0, y: 0 }, { x: 1, y: 0 }];
    const d = new PresentationDirector(anim, planner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));
    await flush();

    // The ram target lands at (3,0) in the authoritative state; the stream carries the push.
    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 3, y: 0 } });
    d.ingestResolution([toHit("atk", "t1", "hit"), statusAdd("t1", "PRONE"), forcedMove("t1", { x: 2, y: 0 }, { x: 3, y: 0 })], target);
    await flush(); await flush(); await flush();

    // The slide fired for t1 (never used to — the knockback was a silent commit with no `animator.move`).
    expect(moveCalls).toHaveLength(1);
    expect(moveCalls[0]!.id).toBe("t1");
    expect(moveCalls[0]!.points).toHaveLength(2);
    // …and the queue drained to the authoritative truth.
    expect(d.getSnapshot()!.combatants.t1!.pos).toEqual(squareCell(3, 0));
  });

  test("a lone miss reads MISS with no HP change — an outcome a diff could never produce", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    // The authoritative state is UNCHANGED (a miss mutates nothing) — a diff path would synthesize
    // no beat at all. The event path still floats MISS.
    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } });
    d.ingestResolution([toHit("atk", "t1", "miss")], target);
    await flush();
    expect(fa.floatCalls).toEqual([{ id: "t1", text: "MISS", tone: "miss" }]);

    fa.releaseFloat();
    await flush();
    expect(d.getSnapshot()).toEqual(target);
  });

  test("snap mid-resolution aborts the float queue and jumps to current", async () => {
    const fa = fakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 }, t2: { x: 4, y: 0 } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" }, t2: { x: 4, y: 0, name: "T2x" } });
    d.ingestResolution([toHit("atk", "t1", "hit"), dmg(2), hp("t1", -2), toHit("atk", "t2", "hit"), dmg(2), hp("t2", -2)], target);
    await flush();
    expect(fa.floatCalls).toHaveLength(1); // only t1's float is in flight

    const snapped = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 9, y: 9 }, t2: { x: 9, y: 8 } });
    d.snap(snapped);
    await flush();
    expect(d.getSnapshot()).toBe(snapped); // jumped to current; the t2 float never fired its commit
    expect(fa.floatCalls).toHaveLength(1); // no further floats after the snap
  });
});

// ── projectile → impact → outcome — sequenced, not concurrent ────────────────────────

describe("PresentationDirector — projectile + impact beats (combat-impact-vfx Phase 1+2)", () => {
  test("a single-target hit compiles to [projectile, impact, attack], strictly sequenced — each resolves before the next plays", async () => {
    const fb = fakeBlockingAnimator();
    const d = new PresentationDirector(fb.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" } });
    d.ingestResolution([toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5)], target);
    await flush();

    // Only the projectile is in flight — the impact + attack beats haven't been reached yet.
    expect(fb.calls).toEqual([{ kind: "projectile", id: "t1" }]);

    // Release the projectile: it resolves, and ONLY THEN does the impact beat play (burst on landing).
    fb.release();
    await flush();
    expect(fb.calls).toEqual([
      { kind: "projectile", id: "t1" },
      { kind: "impact", id: "t1" },
    ]);

    // Release the impact: ONLY THEN does the attack beat play and call float (the outcome).
    fb.release();
    await flush();
    expect(fb.calls).toEqual([
      { kind: "projectile", id: "t1" },
      { kind: "impact", id: "t1" },
      { kind: "float", id: "t1" },
    ]);

    fb.release();
    await flush();
    expect(d.getSnapshot()).toEqual(target);
  });

  test("a single-target miss compiles to [projectile, impact, miss] — a whiff flies, plays its miss look, then floats", async () => {
    const fb = fakeBlockingAnimator();
    const d = new PresentationDirector(fb.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("atk", "t1", "miss")], target);
    await flush();
    expect(fb.calls).toEqual([{ kind: "projectile", id: "t1" }]);

    // The projectile resolves into the whiff (the family's miss look, its own impact beat), and only
    // then the MISS float.
    fb.release();
    await flush();
    expect(fb.calls).toEqual([
      { kind: "projectile", id: "t1" },
      { kind: "impact", id: "t1" },
    ]);
    fb.release();
    await flush();
    expect(fb.calls).toEqual([
      { kind: "projectile", id: "t1" },
      { kind: "impact", id: "t1" },
      { kind: "float", id: "t1" },
    ]);
  });
});

// ── shake + dark-red pulse — hit-only outcome flourish (the testable half) ───────────

describe("PresentationDirector — shake + pulse on hit only (combat-impact-vfx Phase 3)", () => {
  test("an attack beat (a hit that dealt damage) shakes + pulses its target, alongside the float", async () => {
    const fa = fakeShakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" } });
    d.ingestResolution([toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5)], target);
    await flush();

    // The attack beat punched t1 (shake/pulse) AS it floated the outcome — both on the same target.
    expect(fa.shakeCalls).toEqual(["t1"]);
    expect(fa.floatCalls).toEqual(["t1"]);
    // The beat still resolves cleanly (shakeAndPulse settled), so the queue-empty invariant holds.
    expect(d.getSnapshot()).toEqual(target);
  });

  test("a miss beat floats MISS but NEVER shakes/pulses — a whiff doesn't land", async () => {
    const fa = fakeShakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("atk", "t1", "miss")], target);
    await flush();

    expect(fa.floatCalls).toEqual(["t1"]); // the MISS still floats, as before
    expect(fa.shakeCalls).toEqual([]); // …but NO shake/pulse on a whiff — the load-bearing assertion
    expect(d.getSnapshot()).toEqual(target);
  });

  test("a killing blow shakes on the ATTACK beat only, never on the trailing destroyed beat", async () => {
    const fa = fakeShakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" } });
    d.ingestResolution([toHit("atk", "t1", "hit"), dmg(8), hp("t1", -8), destroyStep("t1")], target);
    await flush();

    // Both float-bearing outcomes fired (attack `-8`, then DESTROYED), but only the `attack` beat
    // shook — the `destroyed` beat floats without a punch.
    expect(fa.floatCalls).toEqual(["t1", "t1"]);
    expect(fa.shakeCalls).toEqual(["t1"]);
  });
});

describe("PresentationDirector — combat sound cues (sound-effects Phase 3)", () => {
  test("a hit fires the `impact` cue (on the impact beat) and NO `miss`", async () => {
    const fa = fakeShakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1" } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0, name: "T1x" } });
    d.ingestResolution([toHit("atk", "t1", "hit"), dmg(5), hp("t1", -5)], target);
    await flush();

    // A hit compiles to [projectile, impact, attack]; the impact beat asks for the "impact" cue once.
    expect(fa.soundCalls).toEqual(["impact"]);
  });

  test("a miss fires the distinct `miss` cue and NO `impact`", async () => {
    const fa = fakeShakeAnimator();
    const d = new PresentationDirector(fa.anim, noPlanner);
    d.ingest(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));
    await flush();

    const target = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("atk", "t1", "miss")], target);
    await flush();

    // A whiff compiles to [projectile, miss] — no impact beat, so the whiff cue fires alone.
    expect(fa.soundCalls).toEqual(["miss"]);
  });
});

// ── resolution-step-beats Phase 1: every beat of one single-target attack ────────────────────────
//
// Asserted on the REAL recorded records the narrator's golden tests read (`narrate.fixtures.ts`), so
// the map and the COMMS card are proven against the same steps. Decision 1 A: verdicts and changes
// in standing get their own float; Decision 2 B: every float after the first over the same token is
// a follow-on (compressed pace).

/** Each float in order, as `text` with a leading `~` on a follow-on, and `@id` when it floats over
 *  a token other than the first float's. Silent beats are dropped. */
function floatScript(beats: ReturnType<typeof compileResolution>): string[] {
  const first = beats.find((b) => "float" in b && b.float !== null)?.id;
  return beats.flatMap((b) => {
    if (!("float" in b) || b.float === null) return [];
    const at = b.id === first ? "" : `@${b.id} `;
    return [`${at}${b.float.followOn === true ? "~" : ""}${b.float.text}`];
  });
}

describe("compileResolution — resolution-step-beats Phase 1, on the REAL recorded fixtures", () => {
  test("a Custom Paint Job SAVE: the map shows the interception and the returned structure point, not a bare -1 STRUCTURE (the live defect)", () => {
    // Before this project the map floated "-4" then "-1 Structure" and committed the intercept and
    // the +1 silently: it told the table the mech lost a structure point that Paint Job saved.
    const beats = compileResolution(REAL_CPJ_SUCCESS_STEPS);
    expect(floatScript(beats)).toEqual(["HIT -4", "~-1 STRUCTURE", "~CUSTOM PAINT JOB: SAVED", "~+1 STRUCTURE"]);
    const saved = beats.find((b) => "float" in b && b.float?.text === "CUSTOM PAINT JOB: SAVED");
    expect(saved).toMatchObject({ kind: "status", id: "B", float: { tone: "verdict" } });
  });

  test("a Custom Paint Job that FAILS names the roll, then the table result the cascade ran on to", () => {
    expect(floatScript(compileResolution(REAL_CPJ_FAILED_STEPS))).toEqual([
      "HIT -4", "~-1 STRUCTURE", "~CUSTOM PAINT JOB: 3, FAILS", "~STRUCTURE: GLANCING BLOW", "~+Impaired",
    ]);
  });

  test("a DECLINED Custom Paint Job says so, then the table result", () => {
    expect(floatScript(compileResolution(REAL_CPJ_DECLINED_STEPS))).toEqual([
      "HIT -4", "~-1 STRUCTURE", "~CUSTOM PAINT JOB: DECLINED", "~STRUCTURE: SYSTEM TRAUMA",
    ]);
  });

  test("a structuring hit floats the damage, the structure point, the table row and the row's status, in order", () => {
    const beats = compileResolution(REAL_STRUCTURING_HIT_STEPS);
    expect(floatScript(beats)).toEqual(["HIT -4", "~-1 STRUCTURE", "~STRUCTURE: GLANCING BLOW", "~+Impaired"]);
    // The RAW reset-to-full hp_deltas stay silent commits, never a heal float.
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status", "status", "status", "commit", "commit", "commit"]);
  });

  test("System Trauma on an NHP-carrying mech floats the table row, then NHP CASCADE and the Cascading status", () => {
    expect(floatScript(compileResolution(REAL_SYSTEM_TRAUMA_STEPS))).toEqual([
      "HIT -4", "~-1 STRUCTURE", "~STRUCTURE: SYSTEM TRAUMA", "~NHP CASCADE", "~+Cascading",
    ]);
  });

  test("a killing blow reads HIT, the structure point, the table row, the failed Direct Hit HULL check, then DESTROYED", () => {
    expect(floatScript(compileResolution(REAL_DESTRUCTION_STEPS))).toEqual([
      "HIT -4", "~-1 STRUCTURE", "~STRUCTURE: SYSTEM TRAUMA", "~HULL SAVE: FAIL", "~DESTROYED",
    ]);
  });

  test("an overheat cascade lands on the WIELDER: its stress and table row float over the attacker, whose first float keeps full pace", () => {
    // The stress and table steps fold into the attack run (they don't break it), so the attack float
    // still reads the run's damage; the wielder's own heat changes stay silent (not heat "dealt").
    expect(floatScript(compileResolution(REAL_OVERHEAT_CASCADE_STEPS))).toEqual([
      "HIT -5", "@atk -1 STRESS", "@atk ~OVERHEAT: EMERGENCY SHUNT", "@atk ~+Impaired",
    ]);
  });

  test("heat DEALT to a target floats +N HEAT, and heat-typed damage is not counted as HP lost", () => {
    // Napalm Bomb: 4 burn (HP) plus 4 heat-typed damage that lands as a heat_delta. The old float
    // summed both damage steps and read "-8".
    expect(floatScript(compileResolution(REAL_BURN_ATTACK_STEPS))).toEqual(["HIT -4", "~+4 HEAT"]);
  });

  test("two HP-dealing damage steps split into one float per source, the first carrying the to-hit verdict (CONSTRUCTED: no captured single-target record has two)", () => {
    // Built from the real Napalm Bomb record with its heat-typed step retyped to energy, because no
    // recorded single-target attack deals two HP-dealing types yet.
    const steps = REAL_BURN_ATTACK_STEPS.map((s): ResolvedStep => (s.op === "damage" && s.dtype === "heat" ? { ...s, dtype: "energy", final: 2 } : s))
      .filter((s) => s.op !== "heat_delta");
    const beats = compileResolution(steps);
    expect(floatScript(beats)).toEqual(["HIT -4 BURN", "~-2 EN"]);
    // Only the first source float shakes the token.
    expect(beats.filter((b) => b.kind === "attack")).toHaveLength(1);
  });

  test("an ordinary hit and a crit cost no extra beat: the verdict shares the damage float", () => {
    expect(floatScript(compileResolution(REAL_BOMBARD_STEPS))).toEqual(["HIT -5"]);
    const crit = REAL_BOMBARD_STEPS.map((s): ResolvedStep => (s.op === "to_hit" ? { ...s, result: "crit" } : s));
    expect(floatScript(compileResolution(crit))).toEqual(["CRIT -5"]);
  });

  test("the dice gate lands in front of the first disclosing beat, the hit-only burst ahead of the HIT float", () => {
    const gated = withDiceGate(compileResolution(REAL_CPJ_SUCCESS_STEPS), () => Promise.resolve());
    expect(gated.map((b) => b.kind).slice(0, 4)).toEqual(["projectile", "dice", "impact", "attack"]);
  });
});

describe("PresentationDirector — resolution-step-beats Phase 1 playback", () => {
  test("a Custom Paint Job save plays every float in order, paces the follow-ons, and converges to applyResolved(prev, steps)", async () => {
    const specs: { id: string; text: string; followOn: boolean }[] = [];
    const anim: PresentationAnimator = {
      move: () => Promise.resolve(),
      blink: () => Promise.resolve(),
      fadeIn: () => Promise.resolve(),
      fadeOut: () => Promise.resolve(),
      float(id, spec) {
        specs.push({ id, text: spec.text, followOn: spec.followOn === true });
        return Promise.resolve();
      },
      projectile: () => Promise.resolve(),
      impact: () => Promise.resolve(),
      techBurst: () => Promise.resolve(),
      shakeAndPulse: () => Promise.resolve(),
      sound: () => {},
      focus: () => {},
      cancelAll: () => {},
    };
    const d = new PresentationDirector(anim, noPlanner);
    const prev = stateWith({ A: { x: 0, y: 0 }, B: { x: 3, y: 0 } });
    d.ingest(prev);
    await flush();
    const next = applyResolved(prev, REAL_CPJ_SUCCESS_STEPS);
    d.ingestResolution(REAL_CPJ_SUCCESS_STEPS, next);
    for (let n = 0; n < 10; n++) await flush();
    expect(specs).toEqual([
      { id: "B", text: "HIT -4", followOn: false },
      { id: "B", text: "-1 STRUCTURE", followOn: true },
      { id: "B", text: "CUSTOM PAINT JOB: SAVED", followOn: true },
      { id: "B", text: "+1 STRUCTURE", followOn: true },
    ]);
    expect(d.getSnapshot()).toEqual(next);
  });
});

// ── resolution-step-beats Phase 2: saves and area attacks ─────────────────────────────────────────
//
// A save floats `<STAT> SAVE: PASS|FAIL` over the unit that rolled it. An area attack keeps one
// outcome float per target and adds each target's standing beats (Decision 3 A).

/** Each float's tone in order, silent beats dropped. */
function floatTones(beats: ReturnType<typeof compileResolution>): string[] {
  return beats.flatMap((b) => ("float" in b && b.float !== null ? [b.float.tone] : []));
}

/** A recording animator that resolves every call at once and logs each float. */
function recordingAnimator() {
  const specs: { id: string; text: string; followOn: boolean }[] = [];
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float(id, spec) {
      specs.push({ id, text: spec.text, followOn: spec.followOn === true });
      return Promise.resolve();
    },
    projectile: () => Promise.resolve(),
    impact: () => Promise.resolve(),
    techBurst: () => Promise.resolve(),
    shakeAndPulse: () => Promise.resolve(),
    sound: () => {},
    focus: () => {},
    cancelAll: () => {},
  };
  return { anim, specs };
}

describe("compileResolution — resolution-step-beats Phase 2, on the REAL recorded fixtures", () => {
  test("Concussion Missiles: the hit, the failed HULL save, its Impaired, then the knockback slide", () => {
    const beats = compileResolution(REAL_CONCUSSION_STEPS);
    expect(floatScript(beats)).toEqual(["HIT -2", "~HULL SAVE: FAIL", "~+Impaired"]);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "status", "status", "forced_move", "commit"]);
    expect(beats[3]).toMatchObject({ id: "def", float: { tone: "verdict" } });
  });

  test("an on-hit save that PASSES still floats, because nothing else on the map says it was rolled", () => {
    expect(floatScript(compileResolution(REAL_TALENT_SAVE_PASS_STEPS))).toEqual(["HIT -4", "~HULL SAVE: PASS"]);
  });

  test("a save-ends check reads SAVE, not a stat; a stat-keyed one names its stat", () => {
    expect(floatScript(compileResolution(HEADLESS_CAPTURES.save_ends_pass.steps, undefined, "save_ends"))).toEqual(["SAVE: PASS", "~-Stunned"]);
    expect(floatScript(compileResolution(HEADLESS_CAPTURES.save_ends_two.steps, undefined, "save_ends"))).toEqual([
      "HULL SAVE: FAIL", "~SYSTEMS SAVE: PASS", "~-Tagged",
    ]);
  });

  test("a mine burst floats each victim's save verdict, then that victim's HP loss", () => {
    const capture = HEADLESS_CAPTURES.mine_detonation_hex;
    const beats = compileResolution(capture.steps, undefined, capture.kind);
    expect(floatScript(beats)).toEqual(["AGILITY SAVE: PASS", "~-4", "@mover AGILITY SAVE: PASS", "@mover ~-4"]);
    expect(floatTones(beats)).toEqual(["verdict", "damage", "verdict", "damage"]);
  });

  test("HEX Charges (a save-only area rider): each grunt floats its save verdict, then its damage", () => {
    const capture = HEADLESS_CAPTURES.hex_charges_throw;
    const beats = compileResolution(capture.steps, undefined, capture.kind);
    expect(floatScript(beats)).toEqual(["AGILITY SAVE: FAIL", "~-6", "@e2 AGILITY SAVE: FAIL", "@e2 ~-6"]);
    expect(beats.filter((b) => b.kind === "attack").map((b) => b.id)).toEqual(["e1", "e2"]);
  });

  test("a failed burn check floats the save, then the burn damage; a passed one floats the save alone", () => {
    expect(floatScript(compileResolution(HEADLESS_CAPTURES.burn_tick_fail.steps, undefined, "burn_tick"))).toEqual(["ENGINEERING SAVE: FAIL", "~-4"]);
    expect(floatScript(compileResolution(HEADLESS_CAPTURES.burn_tick_pass.steps, undefined, "burn_tick"))).toEqual(["ENGINEERING SAVE: PASS"]);
  });

  test("a failed disarm floats the SYSTEMS check, then the trap's damage, across the reveal step between them", () => {
    expect(floatScript(compileResolution(HEADLESS_CAPTURES.disarm_mine_detonates.steps, undefined, "disarm_mine"))).toEqual(["SYSTEMS SAVE: FAIL", "~-6"]);
  });

  test("a Mortar Blast keeps one outcome float per target at full pace, behind one shared projectile and impact", () => {
    const beats = compileResolution(REAL_MORTAR_BLAST_STEPS, squareCell(5, 5));
    expect(floatScript(beats)).toEqual(["CRIT -7", "@t2 HIT -5", "@t3 MISS"]);
    // The trailing attack-ordinal bookkeeping folds into T3's miss run, so it adds no beat. The record
    // predates `fx`, so it flies the default tracer: one shared travel, no Blast detonation, and each
    // target's own outcome.
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "attack", "impact", "attack", "impact", "miss"]);
  });

  test("a Mortar Blast that structures one target adds that target's standing beats, between its outcome and the next target's", () => {
    // Decision 3 A: no per-source split, but T2's structure point, table row and status float over
    // T2 before T3's MISS. The reset-to-full and the leftover damage stay silent commits.
    const beats = compileResolution(REAL_MORTAR_STRUCTURE_STEPS, squareCell(5, 5));
    expect(floatScript(beats)).toEqual([
      "CRIT -7", "@t2 HIT -5", "@t2 ~-1 STRUCTURE", "@t2 ~STRUCTURE: GLANCING BLOW", "@t2 ~+Impaired", "@t3 MISS",
    ]);
    expect(floatTones(beats)).toEqual(["damage", "damage", "status", "verdict", "status", "miss"]);
    expect(beats.filter((b) => b.kind === "projectile")).toHaveLength(1);
    expect(beats.filter((b) => b.kind === "impact")).toHaveLength(3);
  });
});

describe("PresentationDirector — resolution-step-beats Phase 2 playback", () => {
  test("a Concussion Missiles hit plays the save verdict over the defender and converges to applyResolved(prev, steps)", async () => {
    const { anim, specs } = recordingAnimator();
    const d = new PresentationDirector(anim, noPlanner);
    const prev = stateWith({ atk: { x: 0, y: 0 }, def: { x: 3, y: 0 } });
    d.ingest(prev);
    await flush();
    const next = applyResolved(prev, REAL_CONCUSSION_STEPS);
    d.ingestResolution(REAL_CONCUSSION_STEPS, next);
    for (let n = 0; n < 10; n++) await flush();
    expect(specs).toEqual([
      { id: "def", text: "HIT -2", followOn: false },
      { id: "def", text: "HULL SAVE: FAIL", followOn: true },
      { id: "def", text: "+Impaired", followOn: true },
    ]);
    expect(d.getSnapshot()).toEqual(next);
  });

  test("a Mortar Blast that structures one target plays every target's floats in order and converges", async () => {
    const { anim, specs } = recordingAnimator();
    const d = new PresentationDirector(anim, noPlanner);
    const prev = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 5, y: 5 }, t2: { x: 6, y: 6 }, t3: { x: 4, y: 4 } });
    const lowT2: EncounterState = { ...prev, combatants: { ...prev.combatants, t2: { ...prev.combatants.t2!, current: { ...prev.combatants.t2!.current, hp: 3 } } } };
    d.ingest(lowT2);
    await flush();
    const next = applyResolved(lowT2, REAL_MORTAR_STRUCTURE_STEPS);
    d.ingestResolution(REAL_MORTAR_STRUCTURE_STEPS, next, { areaOrigin: squareCell(5, 5) });
    for (let n = 0; n < 20; n++) await flush();
    expect(specs.map((f) => `${f.id} ${f.followOn ? "~" : ""}${f.text}`)).toEqual([
      "t1 CRIT -7", "t2 HIT -5", "t2 ~-1 STRUCTURE", "t2 ~STRUCTURE: GLANCING BLOW", "t2 ~+Impaired", "t3 MISS",
    ]);
    expect(d.getSnapshot()).toEqual(next);
  });
});
