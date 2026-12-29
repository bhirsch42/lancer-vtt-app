/**
 * The board's **reveal gate**: the map stops telling the player what happened while the dice that
 * decided it are still in the air.
 *
 * The numbers behind the gate: a single-target hit compiles to `[projectile, impact, attack-float]`,
 * and against the animator's pacing constants the damage number reaches the screen 420ms after the
 * resolution broadcast — a MISS at 220ms, a tech attack at 200ms. The dice for that same resolution
 * stop rolling at p50 750ms / p90 1110ms. So without the gate the board discloses the outcome
 * between a third of a second and nearly a full second before the roll that produced it finishes.
 *
 * The gate is one beat kind. Two properties matter and both are pinned here: it is spliced in front
 * of the first **disclosing** beat (never at the head — the shot still flies and the burst still
 * lands on time), and the serial pump genuinely blocks on it.
 */
import { describe, expect, test } from "bun:test";
import {
  compileResolution,
  withDiceGate,
  PresentationDirector,
  type AnimAnchor,
  type PresentationAnimator,
  type MovePlanner,
} from "./presentationDirector";
import { ATTACK_FAMILIES, emptyEncounter, squareCell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import { partialCombatant } from "@lancer-vtt/domain/testing";

function stateWith(ids: Record<string, { x: number; y: number }>): EncounterState {
  const base = emptyEncounter("e1", "e1");
  const cs: Record<string, Combatant> = {};
  for (const [id, p] of Object.entries(ids)) {
    cs[id] = partialCombatant({ id, name: id, pos: squareCell(p.x, p.y), base: { size: 1, speed: 4, allegiance: "pc" } });
  }
  return { ...base, combatants: cs };
}

function toHit(target: string, result: "hit" | "miss", vs: "evasion" | "edef" = "evasion"): ResolvedStep {
  return { op: "to_hit", attacker: "atk", target, d20: 12, accuracy: 0, bonus: 3, total: 15, vs, defense: 10, result };
}
function dmg(final: number): ResolvedStep {
  return { op: "damage", dtype: "kinetic", dice: [final], bonus: 0, preMitigation: final, ap: false, armor: 0, resisted: false, final, crit: false };
}
function hp(target: string, delta: number): ResolvedStep {
  return { op: "hp_delta", target, delta };
}
function statusAdd(target: string, status: string): ResolvedStep {
  return { op: "status_add", target, status };
}

const noPlanner: MovePlanner = () => null;

/** An animator that records the order things reached the renderer; every call resolves at once. */
function recordingAnimator(): { anim: PresentationAnimator; calls: string[] } {
  const calls: string[] = [];
  const anchor = (a: AnimAnchor): string => (a.kind === "combatant" ? a.id : "cell");
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float: (id: string, spec: { text: string; tone: string }) => {
      calls.push(`float:${id}:${spec.text}`);
      return Promise.resolve();
    },
    projectile: (from: string, to: AnimAnchor) => {
      calls.push(`projectile:${from}->${anchor(to)}`);
      return Promise.resolve();
    },
    impact: (at: AnimAnchor) => {
      calls.push(`impact:${anchor(at)}`);
      return Promise.resolve();
    },
    techBurst: (at: AnimAnchor) => {
      calls.push(`techBurst:${anchor(at)}`);
      return Promise.resolve();
    },
    hitPunch: () => Promise.resolve(),
    shakeAndPulse: () => Promise.resolve(),
    focus: () => {},
    cancelAll: () => {
      calls.push("cancelAll");
    },
    sound: (cue: string) => {
      calls.push(`sound:${cue}`);
    },
  } as unknown as PresentationAnimator;
  return { anim, calls };
}

/** Let queued microtasks/promise chains drain. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await Promise.resolve();
}

describe("withDiceGate — where the hold goes", () => {
  test("a hit: neutral travel, then the dice, then the outcome — the hit-only burst waits too", () => {
    const beats = withDiceGate(compileResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)]), () => Promise.resolve());
    // The shot flies on time (a miss flies too); the burst plays on a hit only, so it would say
    // "hit" while the dice still roll, and waits behind the gate with the number.
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "dice", "impact", "attack"]);
  });

  /** A miss's whiff is a look of its own, so it waits behind the gate like a hit's impact. */
  test("a miss holds its whiff and the MISS float", () => {
    const beats = withDiceGate(compileResolution([toHit("t1", "miss")]), () => Promise.resolve());
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "dice", "impact", "miss"]);
  });

  test("a tech attack streams its glyphs on time and holds the outcome", () => {
    const beats = withDiceGate(compileResolution([toHit("t1", "hit", "edef"), statusAdd("t1", "IMPAIRED")]), () => Promise.resolve());
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "dice", "impact", "attack", "status"]);
  });

  test("exactly ONE gate per resolution, in front of the FIRST reveal — an AoE fan-out doesn't hold per target, and a Blast detonates before it", () => {
    const blast = (st: ResolvedStep): ResolvedStep => ({ ...st, fx: { family: "lobbed", area: { kind: "blast", size: 1 }, palette: "explosive" } }) as ResolvedStep;
    const steps = [blast(toHit("t1", "hit")), dmg(4), hp("t1", -4), blast(toHit("t2", "miss"))];
    const beats = withDiceGate(compileResolution(steps, squareCell(4, 4)), () => Promise.resolve());
    expect(beats.filter((b) => b.kind === "dice")).toHaveLength(1);
    expect(beats.map((b) => b.kind)).toEqual(["projectile", "impact", "dice", "impact", "attack", "impact", "miss"]);
  });

  /**
   * The per-family pin (`attack-animations` 2.1): for every family, single target or area, with and
   * without a Blast, nothing that tells the outcome (an outcome `impact` or a float) plays before the
   * dice, and everything before the dice is identical for a hit, a miss and a crit. The second half
   * is what makes the first mean something: travel that differed by outcome would spoil it however
   * the gate sat.
   */
  describe("no family plays its outcome before the dice land", () => {
    const shapes: { name: string; area?: { kind: "blast" | "burst" | "line" | "cone"; size: number }; origin?: boolean }[] = [
      { name: "single target" },
      { name: "a Blast", area: { kind: "blast", size: 1 }, origin: true },
      { name: "a Line", area: { kind: "line", size: 5 }, origin: true },
    ];
    for (const family of ATTACK_FAMILIES) {
      for (const shape of shapes) {
        test(`${family}, ${shape.name}`, () => {
          const fx = { family, palette: "kinetic" as const, ...(shape.area !== undefined ? { area: shape.area } : {}) };
          const compile = (result: "hit" | "miss" | "crit") => {
            const steps: ResolvedStep[] = [{ ...toHit("t1", result === "miss" ? "miss" : "hit"), result, fx } as ResolvedStep, ...(result === "miss" ? [] : [dmg(4), hp("t1", -4)])];
            return withDiceGate(compileResolution(steps, shape.origin === true ? squareCell(4, 4) : undefined), () => Promise.resolve());
          };
          const before = (beats: ReturnType<typeof compile>) => beats.slice(0, beats.findIndex((b) => b.kind === "dice"));
          for (const result of ["hit", "miss", "crit"] as const) {
            const beats = compile(result);
            expect(beats.filter((b) => b.kind === "dice")).toHaveLength(1);
            for (const b of before(beats)) {
              expect(b.kind === "projectile" || (b.kind === "impact" && b.spec.outcome === "land")).toBe(true);
            }
            // The outcome look itself is behind the gate.
            expect(beats.slice(beats.findIndex((b) => b.kind === "dice")).some((b) => b.kind === "impact" && b.spec.outcome === result)).toBe(true);
          }
          expect(before(compile("miss"))).toEqual(before(compile("hit")));
          expect(before(compile("crit"))).toEqual(before(compile("hit")));
        });
      }
    }
  });

  test("the gate borrows the id of the beat it guards, so the pump's per-id bookkeeping stays unbroken", () => {
    const beats = withDiceGate(compileResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)]), () => Promise.resolve());
    const gate = beats.find((b) => b.kind === "dice")!;
    const guarded = beats[beats.indexOf(gate) + 1]!;
    expect(gate.id).toBe(guarded.id);
    expect(gate.id).toBe("t1");
  });

  test("no wait supplied (the diff path, or an ungated resolution) adds nothing at all", () => {
    const plain = compileResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)]);
    expect(withDiceGate(plain).map((b) => b.kind)).toEqual(plain.map((b) => b.kind));
  });
});

describe("the pump actually blocks on the gate", () => {
  test("the float does not reach the renderer until the dice wait resolves", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, noPlanner);
    d.snap(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));

    let landDice!: () => void;
    const diceWait = () => new Promise<void>((r) => (landDice = r));

    const after = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)], after, { diceWait: () => diceWait });
    await settle();

    // The shot flew — travel discloses nothing, so it is NOT held…
    expect(calls).toContain("projectile:atk->t1");
    // …and neither the hit-only burst nor the number the player is waiting for has been shown.
    expect(calls).not.toContain("impact:t1");
    expect(calls.some((c) => c.startsWith("float:"))).toBe(false);

    landDice();
    await settle();
    expect(calls).toContain("impact:t1");
    expect(calls.some((c) => c.startsWith("float:"))).toBe(true);
  });

  /**
   * A reconnect/skip mid-tumble. `snap` bumps the generation and clears the queue; the pump
   * re-checks its generation after every beat, so a gate still waiting when the snap lands finishes
   * its wait into a queue that no longer exists and commits nothing. The float must never appear
   * after the snap has already jumped the board to current.
   */
  test("a snap arriving mid-wait abandons the drain — the held float never plays", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, noPlanner);
    d.snap(stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } }));

    let landDice!: () => void;
    const diceWait = () => new Promise<void>((r) => (landDice = r));
    const after = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)], after, { diceWait: () => diceWait });
    await settle();
    expect(calls.some((c) => c.startsWith("float:"))).toBe(false);

    d.snap(after); // the reconnect
    landDice(); // the dice land afterwards, into an abandoned drain
    await settle();

    expect(calls.some((c) => c.startsWith("float:"))).toBe(false);
    expect(d.isAnimating()).toBe(false);
  });

  /**
   * The failure mode that would be invisible without this: a gate whose wait never settles would
   * wedge the queue forever, and every beat behind it — including the state commits — with it.
   * Nothing in the shipped path can do that (`awaitResolutionThrow` carries its own ceiling), but
   * the pump must be provably re-entrant afterwards rather than left permanently `running`.
   */
  test("once the wait resolves the queue drains fully and the Director reconciles to target", async () => {
    const { anim } = recordingAnimator();
    const d = new PresentationDirector(anim, noPlanner);
    const before = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.snap(before);

    let landDice!: () => void;
    const after = stateWith({ atk: { x: 0, y: 0 }, t1: { x: 2, y: 0 } });
    d.ingestResolution([toHit("t1", "hit"), dmg(8), hp("t1", -8)], after, {
      diceWait: () => () => new Promise<void>((r) => (landDice = r)),
    });
    await settle();
    expect(d.isAnimating()).toBe(true);

    landDice();
    await settle();
    expect(d.isAnimating()).toBe(false);
  });
});
