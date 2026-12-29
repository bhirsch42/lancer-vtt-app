/**
 * **Every shipped `extra_damage`, classified by how Armor treats it** (BC-019). The classes follow
 * `ExtraDamageAtom.ap` (`effects/atoms.ts`):
 *
 * - `ap`: the entry prints AP; Armor never applies.
 * - `attack`: fired on an attack's hit or crit. Against the attack's target it pays only the Armor
 *   the hit's own damage left (RAW Core p.67 takes Armor once off the attack's total; bonus damage
 *   is "added onto" the attack, p.78).
 * - `bonus-activation`: bonus damage an activation adds after a hit (Overpower Caliber). No attack
 *   is in scope, so it skips Armor.
 * - `standalone`: its own source (a grenade, a thrown rock, a turret drone's shot); pays the
 *   target's Armor in full.
 *
 * The table is the ruling, read against each entry's printed text. A new or changed `extra_damage`
 * in the pack fails here until someone classifies it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";

const OVERLAY_DIR = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay");

type ArmorClass = "ap" | "attack" | "bonus-activation" | "standalone";

const EXPECTED: Record<string, ArmorClass[]> = {
  // "Affected characters … take 2 Explosive damage": a grenade, its own source.
  pg_frag_grenades: ["standalone"],
  // "10 AP Kinetic damage to … any object"; "adjacent … take 2 Kinetic damage".
  "t_siege_specialist:1": ["ap", "standalone"],
  // "taking 1d6 AP energy damage".
  ms_charged_stake: ["ap"],
  // Thermal Grenade: "take 1d6 energy … half damage"; objects "take 10 AP energy damage".
  ms_bb_breach_blast_charges: ["standalone", "standalone", "ap"],
  // "take 1d6 AP kinetic damage".
  ms_webjaw_snare: ["ap"],
  // "take 1d6 Explosive damage. On a success, they take half damage."
  ms_pattern_b_hex_charges: ["standalone", "standalone"],
  // "take 1d6+3 explosive damage … On a success, they take half damage."
  ms_roller_directed_payload_charges: ["standalone", "standalone"],
  // "Your target must pass an Agility save or take 1d6 kinetic damage."
  ms_total_strength_suite_i: ["standalone"],
  // "you can cause it to deal +1d6 bonus damage", applied by a free action after the hit.
  cb_overpower_caliber: ["bonus-activation"],
  // "The turret drone deals 3 Kinetic damage to their target": the drone is the source. Fired in
  // its own context by the attack outcome's reactions, outside the attack's fire, so it pays Armor.
  ms_turret_drones: ["standalone"],
  // "On Critical Hits: Deal +1d6 Kinetic damage."
  npcf_carbon_fiber_sword_ronin: ["attack"],
  // "deals +1d6 kinetic damage on a critical hit."
  "Weakness Analyzer Primed": ["attack"],
  // "+1d6 bonus damage on a critical hit" (Rifle).
  "t_crack_shot:2": ["attack"],
  // "[rules text omitted]."
  npcf_cluster_munitions_bombard: ["attack"],
  // "+3 bonus damage", ranged and melee clauses.
  ms_hunter_lock: ["attack", "attack"],
  // SHOCK: "adjacent characters take 1 AP Energy Damage".
  "t_walking_armory:1": ["ap"],
  // "+1d6 bonus energy damage" on ranged and melee hits.
  "t_nuclear_cavalier:2": ["attack", "attack"],
  // "When you Ram, you deal 2 kinetic damage on hit, and you deal 10 AP kinetic damage when you Ram objects".
  ms_siege_ram: ["attack", "ap"],
};

type Clause = { kind?: string; on?: string; optional?: boolean; match?: { hit?: boolean; crit?: boolean } };

function classify(clause: Clause, atom: { ap?: boolean; bonusDamage?: boolean }): ArmorClass {
  if (atom.ap === true) return "ap";
  // An offered reaction (`optional`) runs in its own context, outside the attack's fire.
  if (clause.optional === true) return "standalone";
  if (clause.kind === "triggered" && clause.on === "attack" && (clause.match?.hit === true || clause.match?.crit === true)) return "attack";
  if (clause.kind === "action" && atom.bonusDamage === true) return "bonus-activation";
  return "standalone";
}

function census(): Record<string, ArmorClass[]> {
  const out: Record<string, ArmorClass[]> = {};
  for (const file of readdirSync(OVERLAY_DIR).sort()) {
    const entry = JSON.parse(readFileSync(join(OVERLAY_DIR, file), "utf8")) as { id: string; effects?: Clause[] };
    for (const clause of entry.effects ?? []) {
      const walk = (x: unknown): void => {
        if (Array.isArray(x)) return x.forEach(walk);
        if (x === null || typeof x !== "object") return;
        const o = x as Record<string, unknown>;
        if (o.op === "extra_damage") (out[entry.id] ??= []).push(classify(clause, o));
        Object.values(o).forEach(walk);
      };
      walk(clause);
    }
  }
  return out;
}

describe("every shipped extra_damage has an Armor class (BC-019)", () => {
  test("the census matches the ruling table", () => {
    expect(census()).toEqual(EXPECTED);
  });
});
