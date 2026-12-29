/**
 * `attackFx` — the attack-animation family rule (`attack-animations` 1.1). The clause table first,
 * over hand-built profiles so each first-match ordering is pinned on its own; then the resolver's
 * stamp, through the real `resolve`/`resolveActivate` spine, where the resolved mode, the selected
 * firing profile and the save-forcing action decide what the map is told.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  redactUndisclosedSteps,
  type Cell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type ResolvedStep,
  type WeaponProfile,
  type WeaponRange,
} from "@lancer-vtt/domain";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { actionFx, attackFx, FX_OVERRIDES } from "./attackFx";
import { SEED_OVERLAY } from "./effects";
import { diceInputSource, resolve, resolveActivate, type Resolved } from "./resolve";
import { spawnPilot } from "./spawn";
import { freezeNpcWeapon } from "./weaponProfile";

function weapon(over: Partial<WeaponProfile> & { range: WeaponRange[] }): WeaponProfile {
  return { id: "w", name: "W", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...over };
}

const tags = (...ids: string[]) => ids.map((id) => ({ id }));
const ranged = (p: WeaponProfile) => attackFx({ profile: p, weapon: p, tech: false, ranged: true }).family;

describe("attackFx — the first-match rule", () => {
  test("a tech attack is a glyph whatever profile rides it", () => {
    const p = weapon({ range: [{ kind: "range", val: 10 }], type: "Cannon" });
    expect(attackFx({ profile: p, weapon: p, tech: true, ranged: false })).toEqual({ family: "glyph", palette: "kinetic" });
  });

  test("an attack resolved as melee is a strike, and a thrown one carries the thrown variant", () => {
    const blade = weapon({ range: [{ kind: "threat", val: 1 }], type: "Melee", tags: tags("tg_thrown") });
    expect(attackFx({ profile: blade, weapon: blade, tech: false, ranged: false })).toEqual({ family: "strike", palette: "kinetic" });
    expect(attackFx({ profile: blade, weapon: blade, tech: false, ranged: false, thrown: true })).toEqual({ family: "strike", palette: "kinetic", thrown: true });
  });

  test("the Ram Cannon's mode decides: melee at Threat, a heavy round beyond it", () => {
    const ram = weapon({ range: [{ kind: "range", val: 5 }, { kind: "threat", val: 2 }], fxClass: "Cannon", eitherMode: true });
    expect(attackFx({ profile: ram, weapon: ram, tech: false, ranged: false }).family).toBe("strike");
    expect(attackFx({ profile: ram, weapon: ram, tech: false, ranged: true }).family).toBe("heavy");
  });

  test("a gun the resolver reads as not ranged (unparseable reach) still fires a round", () => {
    const mimic = weapon({ range: [], type: "???" });
    expect(attackFx({ profile: mimic, weapon: mimic, tech: false, ranged: false }).family).toBe("tracer");
    const unarmed = weapon({ range: [] });
    expect(attackFx({ profile: unarmed, weapon: unarmed, tech: false, ranged: false }).family).toBe("strike");
  });

  test("Line beats every class: a Line CQB is a beam", () => {
    expect(ranged(weapon({ range: [{ kind: "line", val: 5 }], type: "CQB" }))).toBe("beam");
  });

  test("Nexus beats Cone (ruled 2026-10-10): Seeker Cloud is a swarm", () => {
    expect(ranged(weapon({ range: [{ kind: "cone", val: 5 }], fxClass: "Nexus", tags: tags("tg_smart") }))).toBe("swarm");
    expect(ranged(weapon({ range: [{ kind: "cone", val: 3 }], type: "CQB" }))).toBe("spray");
  });

  test("Seeking beats Burst: a Burst missile swarm fans one missile per target", () => {
    expect(ranged(weapon({ range: [{ kind: "burst", val: 5 }], fxClass: "Launcher", tags: tags("tg_seeking") }))).toBe("missile");
    expect(ranged(weapon({ range: [{ kind: "burst", val: 1 }], type: "CQB" }))).toBe("spray");
  });

  test("Arcing beats Launcher; a plain Launcher is a missile", () => {
    expect(ranged(weapon({ range: [{ kind: "range", val: 8 }, { kind: "blast", val: 2 }], type: "Launcher", tags: tags("tg_arcing") }))).toBe("lobbed");
    expect(ranged(weapon({ range: [{ kind: "range", val: 10 }], type: "Launcher" }))).toBe("missile");
  });

  test("Cannon is heavy, CQB a volley, and anything else ranged a tracer", () => {
    expect(ranged(weapon({ range: [{ kind: "range", val: 8 }], type: "Cannon" }))).toBe("heavy");
    expect(ranged(weapon({ range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }], type: "CQB" }))).toBe("volley");
    expect(ranged(weapon({ range: [{ kind: "range", val: 20 }], type: "Rifle" }))).toBe("tracer");
    expect(ranged(weapon({ range: [{ kind: "range", val: 5 }] }))).toBe("tracer");
  });

  test("the override map replaces the rule's family for the named misfits only", () => {
    expect(Object.keys(FX_OVERRIDES).sort()).toEqual(["mw_heavy_machine_gun", "mw_oracle_lmg_i", "mw_pistol", "npcf_light_machine_gun_archer"]);
    const pistol = weapon({ id: "mw_pistol", range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }], type: "CQB" });
    expect(ranged(pistol)).toBe("tracer");
    const oracle = weapon({ id: "mw_oracle_lmg_i", range: [{ kind: "range", val: 15 }], type: "Rifle", tags: tags("tg_arcing") });
    expect(ranged(oracle)).toBe("volley");
  });

  test("the area, palette and Smart flag ride along; variable damage reads as kinetic", () => {
    const howitzer = weapon({ range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }], type: "Cannon", tags: tags("tg_arcing"), damage: { count: 2, sides: 6, bonus: 0, type: "explosive" } });
    expect(attackFx({ profile: howitzer, weapon: howitzer, tech: false, ranged: true })).toEqual({ family: "lobbed", area: { kind: "blast", size: 2 }, palette: "explosive" });
    const smartVariable = weapon({ range: [{ kind: "range", val: 10 }], type: "Nexus", smart: true, damage: { count: 1, sides: 6, bonus: 0, type: "variable" } });
    expect(attackFx({ profile: smartVariable, weapon: smartVariable, tech: false, ranged: true })).toEqual({ family: "swarm", palette: "kinetic", smart: true });
  });

  test("the class word comes off the base weapon, the range and tags off the firing profile", () => {
    const base = weapon({ range: [{ kind: "range", val: 10 }], type: "Cannon" });
    const blastMode = weapon({ id: "w__siege", range: [{ kind: "range", val: 20 }, { kind: "blast", val: 2 }], tags: tags("tg_arcing") });
    expect(attackFx({ profile: blastMode, weapon: base, tech: false, ranged: true }).family).toBe("lobbed");
    expect(attackFx({ profile: base, weapon: base, tech: false, ranged: true }).family).toBe("heavy");
  });
});

describe("actionFx — a non-weapon area action", () => {
  test("a Blast is lobbed, a Line a beam, a Cone or Burst a spray, a bare Range a tracer, no reach nothing", () => {
    expect(actionFx([{ kind: "range", val: 5 }, { kind: "blast", val: 1 }], "explosive")).toEqual({ family: "lobbed", area: { kind: "blast", size: 1 }, palette: "explosive" });
    expect(actionFx([{ kind: "line", val: 5 }], undefined)?.family).toBe("beam");
    expect(actionFx([{ kind: "cone", val: 3 }], undefined)?.family).toBe("spray");
    expect(actionFx([{ kind: "burst", val: 2 }], undefined)?.family).toBe("spray");
    expect(actionFx([{ kind: "range", val: 5 }], undefined)).toEqual({ family: "tracer", palette: "kinetic" });
    expect(actionFx(undefined, "explosive")).toBeUndefined();
    expect(actionFx([], "explosive")).toBeUndefined();
  });
});

describe("freezeNpcWeapon — the class word the fx rule reads", () => {
  test("the last word of the weapon_type line, the non-Melee half of a slash line, nothing for a blank line", () => {
    const base = { id: "npcf_x", name: "X", type: "Weapon", damage: [{ type: "Kinetic", val: 4 }], range: [{ type: "Range", val: 10 }] };
    expect(freezeNpcWeapon({ ...base, weapon_type: "Superheavy Rifle" }, 1).fxClass).toBe("Rifle");
    expect(freezeNpcWeapon({ ...base, weapon_type: "Main Nexus" }, 1).fxClass).toBe("Nexus");
    expect(freezeNpcWeapon({ ...base, weapon_type: "Heavy Melee/Heavy Cannon" }, 1).fxClass).toBe("Cannon");
    expect(freezeNpcWeapon({ ...base, weapon_type: "" }, 1).fxClass).toBeUndefined();
    // The predicate field stays empty for an NPC, so no `weapon_type` predicate starts matching it.
    expect(freezeNpcWeapon({ ...base, weapon_type: "Main Rifle" }, 1).type).toBeUndefined();
  });
});

// ── The resolver's stamp ────────────────────────────────────────────────────────────────────────

const sq = (x: number, y: number): Cell => ({ grid: "square", x, y });

function placed(id: string, pos: Cell, weapons: WeaponProfile[] = []): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    pos,
    base: { maxHp: 20, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, systems: 0, weapons, allegiance: "npc" },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

const toHits = (steps: readonly ResolvedStep[]) => steps.flatMap((s) => (s.op === "to_hit" ? [s] : []));

const RAM_CANNON = weapon({ id: "npcf_ram_cannon_cataphract", instanceId: "npc:0", range: [{ kind: "range", val: 5 }, { kind: "threat", val: 2 }], fxClass: "Cannon", eitherMode: true });
const MORTAR = weapon({ id: "mw_mortar", instanceId: "0:0", type: "Cannon", tags: tags("tg_arcing"), range: [{ kind: "range", val: 15 }, { kind: "blast", val: 1 }], damage: { count: 1, sides: 6, bonus: 0, type: "explosive" } });
const RIFLE = weapon({ id: "mw_rifle", instanceId: "0:1", type: "Rifle", range: [{ kind: "range", val: 10 }] });

const attack = (over: Partial<RequestAttack>): RequestAttack => ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, ...over });

describe("resolve stamps the fx on every to_hit", () => {
  test("a hit and a miss record the same fx: the descriptor never leaks the outcome", () => {
    const s = arena(placed("A", sq(0, 0), [RIFLE]), placed("B", sq(4, 0)));
    const hit = toHits(resolved(resolve({ state: s, intent: attack({ weapon: "0:1" }), input: diceInputSource(scriptedDiceSource([15, 4])) })).steps)[0]!;
    const miss = toHits(resolved(resolve({ state: s, intent: attack({ weapon: "0:1" }), input: diceInputSource(scriptedDiceSource([1])) })).steps)[0]!;
    expect(hit.result).toBe("hit");
    expect(miss.result).toBe("miss");
    expect(hit.fx).toEqual({ family: "tracer", palette: "kinetic" });
    expect(miss.fx).toEqual(hit.fx!);
  });

  test("the Ram Cannon swung at Threat records a strike, fired beyond it a heavy round", () => {
    const near = arena(placed("A", sq(0, 0), [RAM_CANNON]), placed("B", sq(1, 0)));
    const far = arena(placed("A", sq(0, 0), [RAM_CANNON]), placed("B", sq(4, 0)));
    const swing = toHits(resolved(resolve({ state: near, intent: attack({ weapon: "npc:0" }), input: diceInputSource(scriptedDiceSource([15, 4])) })).steps)[0]!;
    const shot = toHits(resolved(resolve({ state: far, intent: attack({ weapon: "npc:0" }), input: diceInputSource(scriptedDiceSource([15, 4])) })).steps)[0]!;
    expect(swing.fx?.family).toBe("strike");
    expect(shot.fx?.family).toBe("heavy");
  });

  test("an area attack stamps every caught target's to_hit with the family and its Blast", () => {
    const s = arena(placed("A", sq(0, 0), [MORTAR]), placed("B", sq(6, 0)), placed("C", sq(7, 0)));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "0:0", target: { kind: "cell", cell: sq(6, 0) } }), input: diceInputSource(scriptedDiceSource([4, 4, 15, 15])) }));
    const fxs = toHits(r.steps).map((t) => t.fx);
    expect(fxs).toHaveLength(2);
    for (const fx of fxs) expect(fx).toEqual({ family: "lobbed", area: { kind: "blast", size: 1 }, palette: "explosive" });
  });

  test("a tech attack (Invade) records a glyph", () => {
    const s = arena(placed("A", sq(0, 0), [RIFLE]), placed("B", sq(3, 0)));
    const r = resolved(resolve({ state: s, intent: attack({ weapon: "act_invade", tech: true }), input: diceInputSource(scriptedDiceSource([15])) }));
    expect(toHits(r.steps)[0]?.fx).toEqual({ family: "glyph", palette: "kinetic" });
  });

  test("class-tier redaction leaves the fx alone (decisions/0081, ruled 2026-10-10)", () => {
    const s = arena(placed("A", sq(0, 0), [RIFLE]), placed("B", sq(4, 0)));
    const steps = resolved(resolve({ state: s, intent: attack({ weapon: "0:1" }), input: diceInputSource(scriptedDiceSource([15, 4])) })).steps;
    const redacted = redactUndisclosedSteps(steps, () => ({ weapons: new Set(["mw_rifle", "W"]), features: new Set<string>() }));
    expect(toHits(redacted)[0]?.fx).toEqual({ family: "tracer", palette: "kinetic" });
  });
});

describe("resolveActivate stamps a save-forcing area action's fx on each save it forces", () => {
  const compendium = loadCoreCompendium();
  const FRAG = "pg_frag_grenades";
  const fragOverlay = { ...SEED_OVERLAY, [FRAG]: JSON.parse(readFileSync(join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${FRAG}.json`), "utf8")) };
  const pilotData: PilotData = {
    id: "p1", callsign: "GHOST", name: "Pilot", level: 2, mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 }, skills: {}, talents: {},
    licenses: [], coreBonuses: [], gear: [FRAG], printedMechs: {}, mechs: [], owner: "actor-1",
  };

  test("a Frag Grenade's Agility saves carry a lobbed, explosive Blast 1 thrown by the pilot at its site", () => {
    const spawned = spawnPilot({ combatantId: "P", pilotData, compendium });
    if (!spawned.ok) throw new Error(spawned.error);
    const pilot: Combatant = { ...spawned.value, pos: sq(0, 0) };
    const action = Object.keys(pilot.base.actionRanges ?? {})[0]!;
    expect(pilot.base.actionRanges?.[action]).toEqual([{ kind: "range", val: 5 }, { kind: "blast", val: 1 }]);
    const s = arena(pilot, placed("B", sq(4, 0)), placed("C", sq(5, 0)));
    const intent: RequestActivate = { type: "request_activate", actor: "P", action, site: sq(4, 0) };
    // Both targets roll a 1 and fail.
    const r = resolveActivate({ state: s, intent, input: diceInputSource(scriptedDiceSource([1, 1])), effects: { overlay: fragOverlay as never } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const saves = r.steps.flatMap((x) => (x.op === "save" ? [x] : []));
    expect(saves.map((x) => x.actor).sort()).toEqual(["B", "C"]);
    for (const save of saves) expect(save.fx).toEqual({ family: "lobbed", area: { kind: "blast", size: 1 }, palette: "explosive", source: "P", site: sq(4, 0) });
  });
});
