/**
 * **A reaction plays as its own beat** (`chained-resolution-sequence` 4.3). The record is a real
 * capture: pc1's Axe hits the Berserker, Aggression forces a Chain Axe swing at pc1, and pc1
 * Braces (`chain.fixtures.ts`' `BRACE_IN_CHAIN`). The Brace is a `reaction` link inside the swing.
 *
 * Pinned: the swing compiles as one attack around the Brace (its damage still floats `HIT -4`),
 * and the Brace plays after the swing's dice and before its burst and number, ringed and captioned
 * on pc1, its float committing nothing; the queue still drains to authoritative.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyResolved, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { BRACE_IN_CHAIN } from "../../../../packages/rules/src/encounter/narrate/chain.fixtures";
import { chainSegments } from "./chainSegments";
import { compileChain, PresentationDirector, type PresentationAnimator } from "./presentationDirector";

const names = (id: string) => BRACE_IN_CHAIN.names[id] ?? id;

let warned: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warned = [];
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
});
afterEach(() => {
  console.warn = realWarn;
  expect(warned).toEqual([]);
});

function unit(id: string, x: number, hp: number): Combatant {
  return {
    id,
    kind: "mech",
    name: names(id),
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp, heat: 0 },
    statuses: [],
    pos: squareCell(x, 0),
  };
}

function before(): EncounterState {
  const cs = [unit("bers", 0, 12), unit("pc1", 1, 20), unit("ally", -1, 20)];
  return { ...emptyEncounter("e", "e"), combatants: Object.fromEntries(cs.map((c) => [c.id, c])) };
}

describe("a Brace inside the Berserker's swing", () => {
  test("the cut: the swing's segment keeps its damage around the Brace, which is its reaction", () => {
    const [primary, swing] = chainSegments(BRACE_IN_CHAIN.steps);
    expect(primary!.reactions).toEqual([]);
    expect(swing!.steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta", "resource_delta"]);
    expect(swing!.reactions.map((r) => [r.link.actor, r.steps.map((s) => s.op)])).toEqual([["pc1", ["status_add"]]]);
  });

  test("the beats: travel, dice, then the Brace (ring, caption, its own dice gate, float), then the burst and the number", () => {
    const beats = compileChain(chainSegments(BRACE_IN_CHAIN.steps), { names, diceWait: () => () => Promise.resolve(), reactionDiceWait: () => () => Promise.resolve() });
    const swingAt = beats.findIndex((b) => b.kind === "caption" && b.text.startsWith("AGGRESSION"));
    const read = beats.slice(swingAt).map((b) =>
      b.kind === "focus" ? `focus ${b.ids.map(names).join(" + ") || "-"}` : b.kind === "caption" ? `caption ${b.text}` : "float" in b && b.float !== null ? `${b.kind} ${names(b.id)} ${b.float.text}` : `${b.kind} ${names(b.id)}`,
    );
    expect(read).toEqual([
      "caption AGGRESSION — BERSERKER",
      "projectile pc1",
      "dice pc1",
      "focus pc1",
      "caption BRACE — PC1",
      "dice pc1",
      "flash pc1 +Braced",
      "focus Berserker + pc1",
      "impact pc1",
      "attack pc1 HIT -4",
      "commit pc1",
      "focus -",
    ]);
  });

  test("played through, the Brace's float lands before the number and the board drains to authoritative", async () => {
    const floats: string[] = [];
    const anim: PresentationAnimator = {
      move: () => Promise.resolve(),
      blink: () => Promise.resolve(),
      fadeIn: () => Promise.resolve(),
      fadeOut: () => Promise.resolve(),
      float: (id, spec) => {
        floats.push(`${names(id)} ${spec.text}`);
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
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, BRACE_IN_CHAIN.steps);
    d.ingestResolution(BRACE_IN_CHAIN.steps, next, {});
    for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
    expect(floats.slice(floats.indexOf("Berserker AGGRESSION — BERSERKER"))).toEqual(["Berserker AGGRESSION — BERSERKER", "pc1 BRACE — PC1", "pc1 +Braced", "pc1 HIT -4"]);
    expect(d.getSnapshot()).toEqual(next);
  });
});
