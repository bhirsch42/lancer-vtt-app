/**
 * **The game-night chain, narrated link by link** (`chained-resolution-sequence` 1.2,
 * `decisions/0210`). The record is the engine-captured `GAME_NIGHT_CHAIN_LINKED_STEPS`
 * (`chain.fixtures.ts`): the production chain as today's referee emits it, with one `link` step at
 * the Berserker's forced swing.
 *
 * Before links, the narrator read the chain as an area fan-out by Little Red Bus ("Little Red Bus
 * fires the Shotgun — Berserker HIT 1, Elite Cataphract HIT 7."): the COMMS card told the table
 * that Brin's Shotgun hit the Cataphract. The first test pins that the production record (no link)
 * still narrates that way, which is the defect the link exists to fix; the rest pin the linked
 * narration.
 */
import { describe, expect, test } from "bun:test";
import { chainLinks, chainParts, narrateResolution } from "./narrate";
import { summarizeAttackGlance } from "./glance";
import { BRACE_IN_CHAIN, GAME_NIGHT_CHAIN_FEED, GAME_NIGHT_CHAIN_LINKED_STEPS } from "./chain.fixtures";

const names = (id: string) => GAME_NIGHT_CHAIN_FEED.names[id] ?? id;
const about = GAME_NIGHT_CHAIN_FEED.about;

describe("the game-night chain narrates link by link", () => {
  test("the production record, which predates links, still reads as the Bus's fan-out (the defect)", () => {
    const n = narrateResolution({ steps: GAME_NIGHT_CHAIN_FEED.steps, about, names, kind: "barrage" });
    expect(n.story).toBe("Little Red Bus fires the Shotgun — Berserker HIT 1, Elite Cataphract HIT 7.");
  });

  test("the story: Brin's shot, then Aggression's random swing, then the destruction, each attributed to its unit", () => {
    const n = narrateResolution({ steps: GAME_NIGHT_CHAIN_LINKED_STEPS, about, names, kind: "barrage" });
    expect(n.story).toBe(
      "Little Red Bus fires the Shotgun at Berserker — HIT, 1 damage. Aggression (random target, d3 = 1): Berserker attacks Elite Cataphract with the Chain Axe — HIT, 7 damage. Elite Cataphract is destroyed.",
    );
    expect(n.outcome).toBe("hit");
  });

  test("the receipt: one block per link, the Bus's shot, then the pick and the structure check under the Berserker's", () => {
    const n = narrateResolution({ steps: GAME_NIGHT_CHAIN_LINKED_STEPS, about, names, kind: "barrage" });
    expect(n.receipt.map((r) => (r.divider ? `== ${r.text}` : `${r.label} | ${r.text}`))).toEqual([
      "BARRAGE | one shot of the Barrage",
      "TO HIT | d20 19  − 3 Difficulty die   = 16   beats Evasion 8",
      " | 2 Difficulty net:  Engaged −1 · Impaired −1",
      "DAMAGE | Shotgun   1d6 kinetic   [2]  = 2",
      "ARMOR | Berserker armor 1      Shotgun 2 → 1",
      "RESIST | Berserker resists kinetic   1 → 1",
      "RESULT | Berserker takes 1 damage.",
      "== Aggression · Berserker",
      "RANDOM | d3 = 1 → Elite Cataphract (of Elite Cataphract, Little Red Bus, Assault)",
      "TO HIT | d20 15  + 1 attack bonus   = 16   beats Evasion 10",
      "DAMAGE | Chain Axe   7 kinetic  = 7",
      "ARMOR | Elite Cataphract armor 0",
      "RESULT | Elite Cataphract takes 1 damage.",
      "STRUCTURE | Elite Cataphract takes 1 structure damage.",
      "STRUCTURE | Elite Cataphract — Structure Damage   1d6 [1]   1 structure left   → Direct Hit",
      "DESTROYED | Elite Cataphract is destroyed.",
    ]);
  });

  test("a hidden feature and weapon fall back to the cause in words, and the story names no sentinel", () => {
    const masked = GAME_NIGHT_CHAIN_LINKED_STEPS.map((s) =>
      s.op === "link" ? { ...s, feature: { name: "undisclosed feature", carrier: s.actor }, weapon: { name: "undisclosed weapon", melee: true as const } } : s,
    );
    const n = narrateResolution({ steps: masked, about, names, kind: "barrage" });
    expect(n.story).toBe(
      "Little Red Bus fires the Shotgun at Berserker — HIT, 1 damage. Forced attack (random target, d3 = 1): Berserker attacks Elite Cataphract — HIT, 7 damage. Elite Cataphract is destroyed.",
    );
    expect(n.receipt.find((r) => r.divider)?.text).toBe("Forced attack · Berserker");
  });

  test("the glance: the Bus's row reads only its own shot; the Berserker's swing and the DESTROYED chip sit under the link", () => {
    const g = summarizeAttackGlance({ steps: GAME_NIGHT_CHAIN_LINKED_STEPS, about, names })!;
    expect(g.actor.name).toBe("Little Red Bus");
    expect(g.targets.map((t) => [t.target.name, t.outcome, t.damage, t.chips.map((c) => c.text)])).toEqual([["Berserker", "HIT", [{ total: 1, dtype: "kinetic" }], []]]);
    expect(g.links).toHaveLength(1);
    const link = g.links![0]!;
    expect(link.cause).toBe("Aggression");
    expect(link.pick).toBe("d3 = 1");
    expect(link.glance.actor.name).toBe("Berserker");
    expect(link.glance.weapon).toEqual({ name: "Chain Axe", melee: true });
    expect(link.glance.targets.map((t) => [t.target.name, t.outcome, t.damage, t.chips.map((c) => c.text)])).toEqual([
      ["Elite Cataphract", "HIT", [{ total: 7, dtype: "kinetic" }], ["−1 STRUCTURE", "DESTROYED"]],
    ]);
  });

  test("chainLinks finds the one boundary, right after the Bus's hit", () => {
    const links = chainLinks(GAME_NIGHT_CHAIN_LINKED_STEPS);
    expect(links.map((l) => l.at)).toEqual([3]);
    expect(GAME_NIGHT_CHAIN_LINKED_STEPS[2]).toMatchObject({ op: "hp_delta", target: "wave-berserker" });
  });
});

describe("a reaction inside a chain narrates as its own block (`chained-resolution-sequence` 4.3)", () => {
  const braceNames = (id: string) => BRACE_IN_CHAIN.names[id] ?? id;

  test("chainParts: the Brace is a reaction of the swing, and the swing keeps its damage around it", () => {
    const parts = chainParts(BRACE_IN_CHAIN.steps);
    expect(parts.map((p) => [p.link?.actor ?? null, p.steps.map((s) => s.op), p.reactions.map((r) => [r.link.actor, r.steps.map((s) => s.op)])])).toEqual([
      [null, ["to_hit", "damage", "hp_delta", "status_add"], []],
      ["bers", ["to_hit", "damage", "hp_delta", "resource_delta"], [["pc1", ["status_add"]]]],
    ]);
  });

  test("the story names the reactor and its reaction after the swing it interrupted", () => {
    expect(narrateResolution({ steps: BRACE_IN_CHAIN.steps, about: BRACE_IN_CHAIN.about, names: braceNames }).story).toBe(
      "pc1 attacks Berserker with the Axe — HIT, 4 damage. Aggression (random target, d2 = 2): Berserker attacks pc1 with the Chain Axe — HIT, 4 damage. Brace: pc1 gains Braced.",
    );
  });
});
