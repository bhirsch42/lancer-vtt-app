/**
 * `npc-features-fielded-roster` Phase 13.1 + 13.2 — the `choose_random` and `forced_attack` atoms
 * and the settled-damage pass, against a REAL Berserker spawned from the purchased v3 fixture and
 * driven through a real `EncounterRoom`.
 *
 * The overlay entries are test-local literals (the tracker's pattern; the shipped
 * `npcf_aggression_berserker` / `npcf_avalanche_charge_berserker` are re-authored in 13.3):
 *
 *   - `AGGRESSION` — `on:"damage"`, `match: { dealt: true }` (Open fork F3: final damage above 0
 *     after mitigation), gated on the latch, then `choose_random` over the characters adjacent to
 *     the Berserker → `forced_attack` with its own Chain Axe.
 *   - `AVALANCHE` — the action half: `choose_random` → `forced_attack`, no move (the move is 13.3's
 *     authoring, not this tock's). Proves the activate site finishes a forced attack too.
 *
 * The board: the Berserker `bers` at the origin, an allied NPC `ally` and a PC mech `pc1` both
 * adjacent. Candidates in id order are `[ally, pc1]`, so a scripted d2 of 1 picks the ally and 2
 * picks the PC. The PC's own melee swing is the mid-sequence damage.
 */
import { BRACE_IN_CHAIN } from "../../packages/rules/src/encounter/narrate/chain.fixtures";
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, type Combatant, type DamageStep, type ResolvedStep, type ToHitStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, type EffectAtom, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  all<T extends EncounterServerMessage["type"]>(type: T) {
    return this.received.filter((m) => m.type === type) as Extract<EncounterServerMessage, { type: T }>[];
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const AGGRESSION_ID = "npcf_aggression_berserker";
const AVALANCHE_ID = "npcf_avalanche_charge_berserker";
const CHAIN_AXE = "npcf_chain_axe_berserker";
const LATCH = "Aggression Spent";

const ADJACENT_PICK: EffectAtom = {
  op: "choose_random",
  in: { shape: "disk", size: 1, origin: "self", select: "character" },
  as: "target",
  effect: [{ op: "forced_attack", weapon: CHAIN_AXE }],
};

const AGGRESSION: OverlayEntry = {
  id: AGGRESSION_ID,
  effects: [
    {
      kind: "triggered",
      on: "damage",
      match: { family: "damage", dealt: true },
      condition: { op: "not", pred: { op: "has_status", who: "self", status: LATCH } },
      effect: [{ op: "add_status", status: LATCH, target: "self", until: { kind: "end_of_round" } }, ADJACENT_PICK],
    },
  ],
};

const AVALANCHE: OverlayEntry = { id: AVALANCHE_ID, effects: [{ kind: "action", activation: "quick", effect: [ADJACENT_PICK] }] };

const OVERLAY = { ...SEED_OVERLAY, [AGGRESSION_ID]: AGGRESSION, [AVALANCHE_ID]: AVALANCHE };

function spawnBerserker(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_berserker");
  if (!cls) throw new Error("npcc_berserker not in the v3 fixture");
  const r = spawnNpc({ combatantId: "bers", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  const b = r.value;
  expect(b.base.npcFeatureEffectIds).toContain(AGGRESSION_ID);
  expect(b.base.weapons?.map((w) => w.id)).toEqual([CHAIN_AXE]);
  // Real armor 1 is kept (the absorbed-hit case needs it); evasion 0 so the PC's scripted d20 hits.
  return { ...b, base: { ...b.base, evasion: 0 }, pos: squareCell(0, 0) };
}

/** A PC mech with a Threat-1 1d6 axe, adjacent to the Berserker. */
function pc(): Combatant {
  return {
    id: "pc1",
    kind: "mech",
    name: "pc1",
    base: {
      allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0,
      weapons: [{ id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 }],
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(1, 0),
  };
}

/** An allied NPC adjacent to the Berserker on the other side. */
function ally(): Combatant {
  return {
    id: "ally",
    kind: "npc",
    name: "ally",
    base: { allegiance: "npc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos: squareCell(-1, 0),
  };
}

function room(dice: number[], cs: Combatant[]) {
  const r = new EncounterRoom({ encounterId: "forced", initial: emptyEncounter("forced", "forced"), dice: scriptedDiceSource(dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = r.join(gm, "gm");
  for (const c of cs) r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  return { room: r, gm, gmId };
}

/** The PC's melee swing at the Berserker, on the PC's own turn — the mid-sequence damage. */
function pcSwings(r: EncounterRoom, gmId: string): void {
  r.handle(gmId, { type: "encounter_intent", intent: { type: "request_attack", attacker: "pc1", target: { kind: "unit", id: "bers" }, weapon: "mw_test_axe", accuracy: 0 } });
}

const toHits = (steps: ResolvedStep[]) => steps.filter((s): s is ToHitStep => s.op === "to_hit");
const damages = (steps: ResolvedStep[]) => steps.filter((s): s is DamageStep => s.op === "damage");

describe("Aggression via the settled-damage pass: a random adjacent pick and a real Chain Axe attack, inside the PC's own resolution", () => {
  test("d2 = 1 picks the ALLY: the Chain Axe resolves against it in the same resolution, and the PC's turn economy is untouched", () => {
    // PC d20 10 (hits evasion 0), PC 1d6 5 (5 - armor 1 = 4 dealt), pick d2 1 (ally), Chain Axe d20 10 (+1 = 11 vs 5). Flat 7.
    const { room: r, gm, gmId } = room([10, 5, 1, 10], [spawnBerserker(), pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);

    expect(gm.last("encounter_prompt")).toBeUndefined();
    const res = gm.last("encounter_change")!.resolution!;
    const steps = res.steps as ResolvedStep[];
    expect(toHits(steps).map((t) => [t.attacker, t.target])).toEqual([
      ["pc1", "bers"],
      ["bers", "ally"],
    ]);
    expect(damages(steps).map((d) => [d.target, d.final])).toEqual([
      ["bers", 4],
      ["ally", 7],
    ]);
    // The pick and the swing ride a `link` step ahead of the Chain Axe's to-hit (`decisions/0210`).
    expect(steps.filter((s) => s.op === "link")).toEqual([
      { op: "link", cause: "forced_attack", actor: "bers", target: "ally", feature: { name: AGGRESSION_ID, carrier: "bers" }, weapon: { name: "Chain Axe", id: CHAIN_AXE, melee: true }, pick: { from: ["ally", "pc1"], roll: 1 } },
    ]);
    expect(steps[steps.findIndex((s) => s.op === "link") + 1]).toMatchObject({ op: "to_hit", attacker: "bers", target: "ally" });

    expect(r.state.combatants.ally!.current.hp).toBe(13);
    expect(r.state.combatants.bers!.current.hp).toBe(8);
    expect(r.state.combatants.bers!.statuses.some((s) => s.name === LATCH)).toBe(true);
    // The forced swing spent nothing of the Berserker's, and did not tick its attack ordinal.
    expect(r.state.activation.reactionSlot.bers ?? 1).toBe(1);
    expect(r.state.combatants.bers!.current.resources?.["attack_ordinal_this_turn"] ?? 0).toBe(0);
  });

  test("d2 = 2 picks the attacking PC: the nested attack halts on the PC's Brace, and the answered re-run replays the pick and lands the hit", () => {
    const { room: r, gm, gmId } = room([10, 5, 2, 10], [spawnBerserker(), pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);

    const prompt = gm.last("encounter_prompt");
    expect(prompt?.prompt.promptId).toBe("brace:pc1");
    expect(r.state.combatants.bers!.current.hp).toBe(12); // nothing applied at the halt

    const answered = { ...prompt!.prompt.intent, choices: { "brace:pc1": "decline" } };
    r.handle(gmId, { type: "encounter_intent", intent: answered });

    const res = gm.last("encounter_change")!.resolution!;
    const steps = res.steps as ResolvedStep[];
    expect(toHits(steps).map((t) => [t.attacker, t.target])).toEqual([
      ["pc1", "bers"],
      ["bers", "pc1"],
    ]);
    expect(damages(steps).map((d) => [d.target, d.final])).toEqual([
      ["bers", 4],
      ["pc1", 7],
    ]);
    expect(steps.find((s) => s.op === "link")).toMatchObject({ actor: "bers", target: "pc1", pick: { from: ["ally", "pc1"], roll: 2 } });
    expect(r.state.combatants.pc1!.current.hp).toBe(13);
    expect(r.state.combatants.ally!.current.hp).toBe(20);
  });

  test("F3: a hit fully absorbed by Armor deals 0 — no latch, no pick die, no forced attack", () => {
    // PC 1d6 = 1, minus armor 1 = 0. No further dice scripted: a pick die would exhaust the source.
    const { room: r, gm, gmId } = room([10, 1], [spawnBerserker(), pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    expect(damages(steps).map((d) => [d.target, d.final])).toEqual([["bers", 0]]);
    expect(toHits(steps)).toHaveLength(1);
    expect(r.state.combatants.bers!.statuses.some((s) => s.name === LATCH)).toBe(false);
  });

  test("the latch caps it: a second damaging hit the same round forces no attack", () => {
    // Two Skirmishes allowed this turn (the Phase 12 latch test's lever), so the PC can swing twice.
    const twice = { ...pc(), base: { ...pc().base, actionAllowances: { skirmish: 2 } } };
    const { room: r, gm, gmId } = room([10, 5, 1, 10, 10, 5], [spawnBerserker(), twice, ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);
    pcSwings(r, gmId);

    const steps = gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];
    expect(toHits(steps).map((t) => t.attacker)).toEqual(["pc1"]);
    expect(r.state.combatants.bers!.current.hp).toBe(4);
    expect(r.state.combatants.ally!.current.hp).toBe(13); // hit once, by the first resolution only
  });

  test("a Berserker the hit DESTROYS makes no forced attack, and says so", () => {
    const bers = spawnBerserker();
    const low = { ...bers, current: { ...bers.current, hp: 4 } };
    const { room: r, gm, gmId } = room([10, 5, 1, 10, 10, 10], [low, pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);

    const res = gm.all("encounter_change").find((m) => m.resolution !== undefined)!.resolution!;
    expect(toHits(res.steps as ResolvedStep[])).toHaveLength(1);
    expect(res.warnings?.some((w) => w.includes("forced attack by Berserker: it is Destroyed — no attack"))).toBe(true);
    expect(r.state.combatants.ally!.current.hp).toBe(20);
  });
});

describe("the activate site finishes a forced attack too (the Avalanche Charge shape, move left to 13.3)", () => {
  test("an NPC action's choose_random → forced_attack resolves the Chain Axe inside the activation's own resolution", () => {
    const { room: r, gm, gmId } = room([2, 10], [spawnBerserker(), pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "bers" } });
    r.handle(gmId, { type: "encounter_intent", intent: { type: "request_activate", actor: "bers", action: `${AVALANCHE_ID}:0` } });

    // pc1 is picked (d2 = 2) and offered Brace on the nested hit.
    const prompt = gm.last("encounter_prompt");
    expect(prompt?.prompt.promptId).toBe("brace:pc1");
    const declined = { ...prompt!.prompt.intent, choices: { "brace:pc1": "decline" } };
    r.handle(gmId, { type: "encounter_intent", intent: declined });

    const res = gm.last("encounter_change")!.resolution!;
    const steps = res.steps as ResolvedStep[];
    expect(toHits(steps).map((t) => [t.attacker, t.target])).toEqual([["bers", "pc1"]]);
    expect(steps.some((s) => s.op === "discharge_set")).toBe(true); // the action's own Recharge discharge still lands
    expect(r.state.combatants.pc1!.current.hp).toBe(13);
  });
});

describe("13.1: an automatic pre-mitigation damage clause's advisory reaches the resolution's warnings", () => {
  test("the shipped Aggression shape (advisory + latch, no `dealt`) — its advisory is on the broadcast resolution", () => {
    const advisoryEntry: OverlayEntry = {
      id: AGGRESSION_ID,
      effects: [{ kind: "triggered", on: "damage", match: { family: "damage" }, effect: [{ op: "advisory", message: "AGGRESSION advisory" }] }],
    };
    const r = new EncounterRoom({
      encounterId: "adv",
      initial: emptyEncounter("adv", "adv"),
      dice: scriptedDiceSource([10, 5]),
      overlay: { ...SEED_OVERLAY, [AGGRESSION_ID]: advisoryEntry },
    });
    const gm = new FakeSocket();
    const gmId = r.join(gm, "gm");
    for (const c of [spawnBerserker(), pc()]) r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);
    expect(gm.last("encounter_change")!.resolution!.warnings).toContain("AGGRESSION advisory");
  });
});

describe("a reaction inside a chain link is its own link and names its reactor (`chained-resolution-sequence` 4.3)", () => {
  test("pc1 Braces against the Berserker's forced Chain Axe: the narrated receipt puts the Brace under the Berserker's link, naming pc1", async () => {
    const { narrateResolution } = await import("@lancer-vtt/rules");
    const { room: r, gm, gmId } = room([10, 5, 2, 10], [spawnBerserker(), pc(), ally()]);
    r.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: "pc1" } });
    pcSwings(r, gmId);
    const prompt = gm.last("encounter_prompt")!;
    expect(prompt.prompt.promptId).toBe("brace:pc1");
    const answered = { ...prompt.prompt.intent, choices: { "brace:pc1": "brace" } };
    r.handle(gmId, { type: "encounter_intent", intent: answered });
    const res = gm.last("encounter_change")!.resolution!;
    const steps = res.steps as ResolvedStep[];
    const names = (id: string) => ({ bers: "Berserker", pc1: "pc1", ally: "ally" })[id] ?? id;
    const rows = narrateResolution({ steps, about: res.about, names }).receipt.map((row) => (row.divider ? `== ${row.text}` : `${row.label} | ${row.text}`));
    const linkAt = rows.findIndex((row) => row.startsWith("== "));
    expect(rows[linkAt]).toBe("== Aggression · Berserker");
    // 4.3: the Brace is its own reaction link inside the swing, and the swing's damage stays one
    // attack around it (the resume hands it back to the Berserker).
    expect(steps.filter((s) => s.op === "link").map((s) => (s.op === "link" ? [s.cause, s.actor, s.feature?.name ?? null] : []))).toEqual([
      ["forced_attack", "bers", "npcf_aggression_berserker"],
      ["reaction", "pc1", "brace"],
      ["resume", "bers", null],
    ]);
    expect(rows.slice(linkAt)).toContain("== Brace · pc1");
    // The committed capture the director and card tests read is this record.
    expect(steps).toEqual(BRACE_IN_CHAIN.steps);
    expect(rows.at(-1)).toBe("STATUS | pc1 gains Braced (until the end of its next turn)");
    expect(narrateResolution({ steps, about: res.about, names }).story).toBe(
      "pc1 attacks Berserker with the Axe — HIT, 4 damage. Aggression (random target, d2 = 2): Berserker attacks pc1 with the Chain Axe — HIT, 4 damage. Brace: pc1 gains Braced.",
    );
  });
});
