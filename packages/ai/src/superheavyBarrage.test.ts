/**
 * The AI fires Superheavy weapons by **Barrage** (Core p.70: "SUPERHEAVY weapons are too
 * cumbersome to use in a SKIRMISH, and can only be fired as part of a BARRAGE"). Since the referee
 * refuses a Superheavy Skirmish (`checkSuperheavySkirmish`), a generator that only emitted
 * `request_attack` never fired the Sniper's Anti-Materiel Rifle or the Bombard Cannon at all.
 *
 *   - the generator's attack leg for a Superheavy is a `request_barrage` committing its mount
 *     alone, and it passes {@link checkBarrageLegal}; a Main weapon on the same mech still
 *     Skirmishes;
 *   - end to end: a REAL spawned Sniper, autoplayed over a real {@link DirectRefereeHandle}, fires
 *     its AMR as a Barrage with zero rejections and damages its target.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource, spawnNpc, type NpcClassBlock } from "@lancer-vtt/rules";
import { unwrap } from "@lancer-vtt/shared";
import { autoplayActivation } from "./autoplay";
import { DirectRefereeHandle } from "./directRefereeHandle";
import { generateMacroMoves } from "./generator";
import { checkBarrageLegal } from "./legality";

const GM = "gm";
const compendium = loadCoreCompendium();
const V3_LCP = join(import.meta.dir, "..", "..", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

function sniper(pos: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const npcClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper")!;
  const r = spawnNpc({ combatantId: "sniper", npcClass, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(`spawnNpc failed: ${r.error}`);
  return { ...r.value, pos };
}

function target(id: string, allegiance: "pc" | "npc", pos: Combatant["pos"]): Combatant {
  return {
    id, kind: "mech", name: id, pos,
    base: { allegiance, maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [] },
    current: { hp: 30, heat: 0 },
    statuses: [],
  };
}

const weapon = (id: string, mount: string): WeaponProfile => ({
  id, name: id, mount, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 8 }],
});

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

function activate(s: EncounterState, id: string): EncounterState {
  const side = s.combatants[id]!.base.allegiance === "npc" ? "npc" : "pc";
  const sided = unwrap(applyEncounter(s, { type: "set_activation", actorId: GM, activation: freshActivation(side) })).state;
  return unwrap(applyEncounter(sided, { type: "activate_unit", actorId: GM, combatantId: id })).state;
}

describe("generateMacroMoves — a Superheavy's attack leg is a Barrage", () => {
  test("the Sniper's AMR is offered as a request_barrage committing its own mount, and every one is Barrage-legal", () => {
    const state = activate(arena(sniper(squareCell(0, 0)), target("pc", "pc", squareCell(5, 0))), "sniper");
    const attacks = generateMacroMoves({ state, actorId: "sniper", compendium }).flatMap((m) => (m.attack ? [m.attack] : []));
    const amr = attacks.filter((a) => a.weapon === "npc:0");
    expect(amr.length).toBeGreaterThan(0);
    for (const a of amr) {
      expect(a.intent).toEqual({ type: "request_barrage", attacker: "sniper", target: { kind: "unit", id: "pc" }, weapon: "npc:0", mounts: ["mount:0"], accuracy: 0 });
      if (a.intent.type === "request_barrage") expect(checkBarrageLegal(state, a.intent).ok).toBe(true);
    }
  });

  test("a mech's Superheavy Barrages on its own mount; its Main weapon still Skirmishes", () => {
    const mech: Combatant = {
      ...target("mech", "pc", squareCell(0, 0)),
      base: {
        ...target("mech", "pc", null).base,
        weapons: [weapon("main", "Main"), weapon("sh", "Superheavy")],
        mounts: [{ type: "Main", slots: [{ weaponInstanceId: "main" }] }, { type: "Heavy", slots: [{ weaponInstanceId: "sh" }] }],
      },
    };
    const state = activate(arena(mech, target("foe", "npc", squareCell(3, 0))), "mech");
    const stay = generateMacroMoves({ state, actorId: "mech", compendium }).filter((m) => !m.moved && m.attack);
    const byWeapon = new Map(stay.map((m) => [m.attack!.weapon, m.attack!.intent]));
    expect(byWeapon.get("sh")).toMatchObject({ type: "request_barrage", mounts: ["mount:1"] });
    expect(byWeapon.get("main")).toMatchObject({ type: "request_attack" });
  });
});

describe("autoplayActivation — the Sniper fires its AMR (real referee)", () => {
  test("the AMR resolves as a Barrage with zero rejections and damages the target", async () => {
    const state = activate(arena(sniper(squareCell(0, 0)), target("pc", "pc", squareCell(5, 0))), "sniper");
    // d20 18 hits Evasion 5 comfortably; the rest feed any accuracy d6s.
    const handle = new DirectRefereeHandle({ state, dice: scriptedDiceSource([18, 6, 6, 6, 6]), compendium, actorId: GM });

    const outcome = await autoplayActivation({ handle, unitId: "sniper", compendium });

    expect(outcome.kind).toBe("completed");
    for (const step of outcome.steps) expect(step.observation.rejection).toBeNull();
    const shots = outcome.steps.filter((s) => s.op === "attack");
    expect(shots.map((s) => s.plan?.move.attack?.intent.type)).toEqual(["request_barrage"]);
    const final = outcome.steps[outcome.steps.length - 1]!.observation.state;
    expect(final.combatants["pc"]!.current.hp).toBeLessThan(30);
  });
});
