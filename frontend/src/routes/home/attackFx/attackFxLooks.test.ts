/**
 * The attack looks spawn and clean up after themselves (`attack-animations` 3.1): every family,
 * every outcome, single target and area, leaves both layers empty once its scene clock has run out,
 * and a pending hold (a swarm's orbit, a Smart reticle) lets go even when no outcome arrives. Pixi's
 * `Graphics` builds its geometry without a renderer, so this runs headless; what each look LOOKS
 * like is the screenshot pass's job.
 */
import { describe, expect, test } from "bun:test";
import { Container } from "pixi.js";
import { ATTACK_FAMILIES, type AttackFx } from "@lancer-vtt/domain";
import type { FxUnit } from "../../../lib/encounter/attackFxItems";
import { createAttackFxLooks, PENDING_TTL_MS } from "./attackFxLooks";
import { FxScene } from "./fxScene";

const CELL = 40;
const A: FxUnit = { id: "a", x: 60, y: 100, r: 19 };
const T1: FxUnit = { id: "t1", x: 300, y: 100, r: 19 };
const T2: FxUnit = { id: "t2", x: 340, y: 60, r: 19 };

function rig() {
  const over = new Container();
  const under = new Container();
  const scene = new FxScene({ over, under }, mulberry(7));
  const looks = createAttackFxLooks(scene, CELL);
  const run = (ms: number) => {
    for (let t = 0; t < ms; t += 16) scene.step(16);
  };
  return { over, under, scene, looks, run };
}

function mulberry(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe("attack looks — every family spawns, plays and self-removes", () => {
  for (const family of ATTACK_FAMILIES) {
    for (const outcome of ["hit", "miss", "crit"] as const) {
      test(`${family}, single target, ${outcome}`, () => {
        const { over, under, scene, looks, run } = rig();
        const fx: AttackFx = { family, palette: family === "glyph" ? "kinetic" : "burn", smart: true };
        looks.travel({ fx, attacker: A, to: T1, targets: [T1], reduced: false });
        run(200);
        expect(over.children.length + under.children.length).toBeGreaterThan(0);
        run(800);
        looks.outcome({ fx, outcome, attacker: A, at: T1, area: false, reduced: false });
        run(3000);
        expect(scene.busy).toBe(false);
        expect(over.children).toHaveLength(0);
        expect(under.children).toHaveLength(0);
      });
    }
    test(`${family}, a Blast catching two targets, detonation then mixed outcomes`, () => {
      const { over, under, scene, looks, run } = rig();
      const fx: AttackFx = { family, palette: "explosive", area: { kind: "blast", size: 2 } };
      const site = { x: 300, y: 100 };
      looks.travel({ fx, attacker: A, to: site, targets: [T1, T2], reduced: false });
      run(500);
      looks.outcome({ fx, outcome: "land", attacker: A, at: { id: "", ...site, r: CELL / 2 }, area: true, reduced: false });
      run(400);
      looks.outcome({ fx, outcome: "hit", attacker: A, at: T1, area: true, reduced: false });
      looks.outcome({ fx, outcome: "miss", attacker: A, at: T2, area: true, reduced: false });
      run(3000);
      expect(scene.busy).toBe(false);
      expect(over.children.length + under.children.length).toBe(0);
    });
  }

  test("a held look (swarm drones, a Smart reticle) lets go when no outcome ever arrives", () => {
    const { over, under, scene, looks, run } = rig();
    looks.travel({ fx: { family: "swarm", palette: "kinetic", smart: true }, attacker: A, to: T1, targets: [T1], reduced: false });
    run(1000);
    expect(over.children.length).toBeGreaterThan(0);
    run(PENDING_TTL_MS + 500);
    expect(scene.busy).toBe(false);
    expect(over.children.length + under.children.length).toBe(0);
  });

  test("clear drops every live look at once (a snap)", () => {
    const { over, scene, looks, run } = rig();
    looks.travel({ fx: { family: "swarm", palette: "kinetic" }, attacker: A, to: T1, targets: [T1], reduced: false });
    run(600);
    looks.clear();
    expect(scene.busy).toBe(false);
    expect(over.children).toHaveLength(0);
  });

  test("reduced motion draws a short, still flash and nothing that holds", () => {
    const { over, scene, looks, run } = rig();
    const fx: AttackFx = { family: "missile", palette: "explosive" };
    looks.travel({ fx, attacker: A, to: T1, targets: [T1], reduced: true });
    looks.outcome({ fx, outcome: "hit", attacker: A, at: T1, area: false, reduced: true });
    expect(over.children.length).toBeGreaterThan(0);
    run(400);
    expect(scene.busy).toBe(false);
    expect(looks.log().map((e) => [e.phase, e.reduced])).toEqual([["travel", true], ["outcome", true]]);
  });

  test("the debug log names each phase, family and outcome in order", () => {
    const { looks } = rig();
    const fx: AttackFx = { family: "heavy", palette: "kinetic" };
    looks.travel({ fx, attacker: A, to: T1, targets: [T1], reduced: false });
    looks.outcome({ fx, outcome: "crit", attacker: A, at: T1, area: false, reduced: false });
    expect(looks.log().map(({ phase, family, outcome }) => ({ phase, family, outcome }))).toEqual([
      { phase: "travel", family: "heavy", outcome: undefined },
      { phase: "outcome", family: "heavy", outcome: "crit" },
    ]);
  });
});

test("a second attack on the same target starts its own hold: the first shot's outcome does not resolve it", () => {
  const { over, looks, run } = rig();
  // A Smart tracer: its reticle holds on the target until that shot's own outcome.
  const fx: AttackFx = { family: "tracer", palette: "kinetic", smart: true };
  looks.travel({ fx, attacker: A, to: T1, targets: [T1], reduced: false });
  run(700);
  looks.outcome({ fx, outcome: "hit", attacker: A, at: T1, area: false, reduced: false });
  run(1500);
  looks.travel({ fx, attacker: A, to: T1, targets: [T1], reduced: false });
  run(900);
  // The second reticle is still closed on the target, waiting for its own dice.
  expect(over.children.length).toBeGreaterThan(0);
});
