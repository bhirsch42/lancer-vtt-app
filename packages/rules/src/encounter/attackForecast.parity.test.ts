/**
 * **The forecast's contract** (`projects/target-hover-forecast.md` 1.3): for every case below,
 * `forecastAttack` and the real `resolve` run on the same state and intent, and the forecast must
 * agree with what the resolution RECORDED — the net against `statusAccuracy`, the contributions
 * against `accuracyContributions` plus the declared / cover terms, the defence against `vs` /
 * `defense` / `evasionCap`, advantage against `advantageDrop`, and Armor / Resistance / Immunity /
 * AP against each weapon `damage` step.
 *
 * Every fixture is a real spawn (`spawnMech` / `spawnNpc`) over the real compendium, resolved
 * through the real shipped sidecar merged the way `WorldRooms.boot` merges it — the shape
 * `accuracyContributionsRealSpawn.test.ts` establishes, and for the same reason: a hand-built
 * profile or overlay bypasses the tag freeze and would agree by construction.
 *
 * **Each case also asserts the thing it is named for actually happened** (`expectCase`), so a
 * fixture that quietly stops producing its contribution fails here rather than passing as two
 * empty lists that match.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  FORECAST_UNKNOWN,
  UNDISCLOSED_FEATURE_NAME,
  applyEncounter,
  emptyEncounter,
  loadEncounter,
  maskAttackForecast,
  squareCell,
  loadedResourceKey,
  weaponInstanceKey,
  type AttackForecast,
  type Cell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type PilotData,
  type ToHitStep,
  customTerrainCell,
  sideOf,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { forecastAreaAttack, forecastAttack, toHitChance, type ForecastAttackArgs } from "./attackForecast";
import { SEED_OVERLAY } from "./effects";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolve, type Resolved } from "./resolve";
import { spawnMech, spawnNpc, type NpcClassBlock } from "./spawn";

const ROOT = join(import.meta.dir, "..", "..", "..", "..");
const V3_LCP = join(ROOT, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const SIDECAR_DIR = join(ROOT, "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

const EVEREST = "mf_standard_pattern_i_everest";
const DRAKE = "mf_drake";

function pilotWith(id: string, weaponId: string, opts: { frame?: string; talents?: Record<string, number> } = {}): PilotData {
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: opts.talents ?? {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "carrier",
        frameId: opts.frame ?? EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Heavy", slots: [{ weaponId }] }] }],
      },
    ],
    owner: "actor-1",
  };
}

type Spawn = { pos: Cell; statuses?: string[] };
function withPlacement(c: Combatant, s: Spawn): Combatant {
  return { ...c, pos: s.pos, statuses: [...c.statuses, ...(s.statuses ?? []).map((name) => ({ name, expiry: { kind: "until_removed" as const } }))] };
}
function mech(id: string, weaponId: string, s: Spawn & { frame?: string; talents?: Record<string, number> }): Combatant {
  const opts = { ...(s.frame !== undefined ? { frame: s.frame } : {}), ...(s.talents !== undefined ? { talents: s.talents } : {}) };
  return withPlacement(unwrap(spawnMech({ combatantId: id, pilotData: pilotWith(id, weaponId, opts), mechIdx: 0, compendium })), s);
}
function npc(id: string, classId: string, s: Spawn & { optional?: string[] }): Combatant {
  const npcClass = (compendium.list("npc_class") as NpcClassBlock[]).find((c) => c.id === classId)!;
  const r = spawnNpc({ combatantId: id, npcClass, tier: 1, compendium, ...(s.optional !== undefined ? { optionalFeatureIds: s.optional } : {}) });
  if (!r.ok) throw new Error(`spawnNpc ${classId}: ${r.error}`);
  return withPlacement(r.value, s);
}

function arena(cs: Combatant[], terrain: { cell: Cell; cover: "soft" | "hard" }[] = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  return s;
}

/** The first weapon's instance key — what a `request_attack.weapon` names. */
function weaponOf(state: EncounterState, id: string): string {
  return weaponInstanceKey(state.combatants[id]!.base.weapons![0]!);
}

type Run = { forecast: AttackForecast; toHit: ToHitStep; damage: DamageStep[]; resolved: Resolved };

/**
 * Forecast, then resolve the same intent with scripted dice (non-interactive, so no reaction
 * window halts), then check every parity field. Returns both for the case's own assertions.
 */
function parity(state: EncounterState, args: Omit<ForecastAttackArgs, "overlay">, dice: number[]): Run {
  const f = forecastAttack(state, { ...args, overlay: MERGED });
  if ("illegal" in f) throw new Error(`forecast illegal: ${f.illegal}`);
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attackerId,
    target: { kind: "unit", id: args.targetId },
    accuracy: args.accuracy ?? 0,
    ...(args.weapon !== undefined ? { weapon: args.weapon } : {}),
    ...(args.tech ? { tech: true } : {}),
    ...(args.choices !== undefined ? { choices: args.choices } : {}),
  };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay: MERGED } });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  const toHit = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!toHit) throw new Error("no to_hit step");
  const damage = r.steps.filter((s): s is DamageStep => s.op === "damage" && s.target === args.targetId && s.source?.kind === "weapon");

  // ── to_hit parity ──
  const sa = toHit.statusAccuracy!;
  expect(f.net).toBe(sa.intent + sa.attacker + sa.target + (sa.cover ?? 0) + (sa.weapon ?? 0));
  const recorded = f.contributions.filter((c) => c.kind === "modifier" || c.kind === "weapon").map(({ kind: _k, ...c }) => c);
  expect(recorded).toEqual(toHit.accuracyContributions ?? []);
  expect(f.contributions.find((c) => c.kind === "intent")?.value ?? 0).toBe(sa.intent);
  expect(f.contributions.find((c) => c.kind === "weapon")?.value ?? 0).toBe(sa.weapon ?? 0);
  const coverTerm = f.contributions.find((c) => c.kind === "cover");
  expect(coverTerm?.value ?? 0).toBe(sa.cover ?? 0);
  expect(f.cover).toBe(toHit.cover ?? "none");
  expect(f.bonus).toBe(toHit.bonus);
  expect(f.defence.vs).toBe(toHit.vs);
  expect(f.defence.value).toBe(toHit.defense);
  expect(f.defence.evasionCap).toBe(toHit.evasionCap);
  expect(f.riders.advantage).toBe(toHit.advantageDrop !== undefined);
  // The roll the step recorded is one the forecast's own d20 + bonus + pool arithmetic can produce.
  expect(toHit.total).toBe(toHit.d20 + f.bonus + toHit.accuracy);

  // ── damage parity (one weapon damage step per instance on a hit) ──
  if (f.damage === null) {
    expect(damage).toEqual([]);
  } else {
    // A hit records one weapon damage step per instance, so the loop below is never vacuous on a hit.
    if (toHit.result !== "miss") expect(damage.length).toBe(new Set(f.damage.perType.map((p) => p.instance)).size);
    for (const [i, step] of damage.entries()) {
      const row = f.damage.perType.find((p) => p.instance === i && p.type === step.dtype);
      expect(row).toBeDefined();
      expect(step.ap).toBe(f.damage.ap);
      expect(step.armor).toBe(row!.armor);
      expect(step.immune === true).toBe(row!.immune);
      // `resisted` is `resistant && damage survived Armor`: equal whenever anything got through.
      if (step.preMitigation - step.armor > 0) expect(step.resisted).toBe(row!.resistant);
    }
  }
  return { forecast: f, toHit, damage, resolved: r };
}

const A = squareCell(0, 0);
const B = squareCell(3, 0);
/** Enough 3s to feed any accuracy pool and damage roll (a d20 face of 15 never crits at these bonuses). */
const HIT = [15, 3, 3, 3, 3, 3, 3, 3, 3, 3];

describe("forecastAttack parity — accuracy sources", () => {
  test("Accurate (mech tg_accurate) — attacker-side +1, named tg_accurate", () => {
    const s = arena([mech("A", "mw_anti_materiel_rifle", { pos: A }), mech("B", "mw_anti_materiel_rifle", { pos: B })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "tg_accurate", carrier: "A", side: "attacker", value: 1 });
    expect(forecast.net).toBe(1);
  });

  test("Inaccurate (mech tg_inaccurate) — attacker-side −1", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "tg_inaccurate", carrier: "A", side: "attacker", value: -1 });
    expect(forecast.net).toBe(-1);
  });

  test("innate NPC weapon accuracy (Sniper's Anti-Materiel Rifle) — its own `weapon` term, named by weapon id", () => {
    const s = arena([npc("A", "npcc_sniper", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    const sniperWeapon = s.combatants.A!.base.weapons!.find((w) => (w.accuracy ?? 0) !== 0)!;
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponInstanceKey(sniperWeapon) }, HIT);
    const term = forecast.contributions.find((c) => c.kind === "weapon");
    expect(term).toEqual({ kind: "weapon", name: sniperWeapon.id, carrier: "A", side: "attacker", value: sniperWeapon.accuracy! });
    expect(toHit.statusAccuracy?.weapon).toBe(sniperWeapon.accuracy!);
    // The NPC weapon's own tier-resolved attack bonus, not the class-level one.
    expect(forecast.bonus).toBe(sniperWeapon.attackBonus!);
  });

  test("Lock On on the target (+1) and Impaired on the attacker (−1), with the declared accuracy leading", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A, statuses: ["Impaired"] }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Lock On"] })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A"), accuracy: 2 }, HIT);
    expect(forecast.contributions[0]).toEqual({ kind: "intent", name: "declared", carrier: "A", side: "attacker", value: 2 });
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "Impaired", carrier: "A", side: "attacker", value: -1 });
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "Lock On", carrier: "B", side: "target", value: 1 });
    // declared +2, Inaccurate −1, Impaired −1, Lock On +1.
    expect(forecast.net).toBe(1);
    expect(forecast.riders.consumeOnHit.length).toBeGreaterThan(0);
  });
});

describe("forecastAttack parity — cover", () => {
  test("soft terrain cover on the line — −1, the last contribution", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })], [{ cell: squareCell(1, 0), cover: "soft" }]);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(toHit.cover).toBe("soft");
    expect(forecast.contributions.at(-1)).toEqual({ kind: "cover", name: "soft cover", carrier: "B", side: "target", value: -1 });
  });

  test("hard terrain cover adjacent to the target — −2", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(toHit.cover).toBe("hard");
    expect(forecast.contributions.at(-1)).toEqual({ kind: "cover", name: "hard cover", carrier: "B", side: "target", value: -2 });
  });

  test("the Soft Cover status floors an uncovered line to soft", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Soft Cover"] })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.cover).toBe("soft");
  });

  test("Seeking ignores the same hard cover", () => {
    const s = arena([mech("A", "mw_smartgun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.cover).toBe("none");
    expect(forecast.contributions.some((c) => c.kind === "cover")).toBe(false);
  });

  test("Thrown carries cover back onto a melee weapon", () => {
    const s = arena([mech("A", "mw_tactical_knife", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.cover).toBe("hard");
  });
});

describe("forecastAttack parity — Vanguard 2 ignores cover", () => {
  test("a CQB shot within 3 drops the hard cover term, on both resolver and forecast", () => {
    const s = arena([mech("A", "mw_shotgun", { pos: A, talents: { t_vanguard: 2 } }), mech("B", "mw_shotgun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(toHit.cover ?? "none").toBe("none");
    expect(forecast.contributions.find((c) => c.kind === "cover")).toBeUndefined();
  });

  test("control: without the talent the same shot takes the hard cover", () => {
    const s = arena([mech("A", "mw_shotgun", { pos: A }), mech("B", "mw_shotgun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.cover).toBe("hard");
  });
});

describe("forecastAttack parity — defence", () => {
  test("Stunned caps Evasion at the cap facet, and cappedFrom names the frozen Evasion", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Stunned"] })]);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(toHit.evasionCap).toBeDefined();
    expect(forecast.defence.value).toBe(Math.min(s.combatants.B!.base.evasion, toHit.evasionCap!));
    expect(forecast.defence.cappedFrom).toBe(s.combatants.B!.base.evasion);
  });

  test("Smart rolls against E-Defense", () => {
    const s = arena([mech("A", "mw_nexus_hunter_killer", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.defence.vs).toBe("edef");
    expect(forecast.defence.value).toBe(s.combatants.B!.base.edef);
  });

  test("a tech Invade rolls vs E-Defense, takes no cover, and forecasts no weapon damage", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })], [{ cell: squareCell(2, 0), cover: "hard" }]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.techAttack).toBe(true);
    expect(forecast.defence.vs).toBe("edef");
    expect(forecast.cover).toBe("none");
    expect(forecast.damage).toBeNull();
  });
});

/**
 * `projects/tech-attack-inherits-weapon-tags.md`: a tech attack names an ACTION id, which
 * `selectWeapon` cannot find, and it used to fall back to the attacker's first weapon — whose
 * tags then folded into the to-hit. RAW scopes a weapon tag to "attacks made with this weapon"
 * (Core, ACCURATE / INACCURATE), and a tech attack is not one. Each case pairs with a weapon-attack
 * control on the SAME state, so a mechanism that dropped every tag could not pass.
 */
describe("forecastAttack parity — a tech attack reads no weapon", () => {
  // The attacker's only weapon is the AMR: Accurate, AP, Loading, Ordnance.
  const scene = () => arena([mech("A", "mw_anti_materiel_rifle", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Lock On"] })]);
  const loadedKey = (s: EncounterState) => loadedResourceKey(weaponOf(s, "A"));

  test("Invade from an Accurate first weapon: no Accurate, the net is Lock On alone, on both resolver and forecast", () => {
    const s = scene();
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.contributions).toEqual([{ kind: "modifier", name: "Lock On", carrier: "B", side: "target", value: 1 }]);
    expect(forecast.net).toBe(1);
    expect(toHit.statusAccuracy?.attacker).toBe(0);
    expect(toHit.accuracyContributions).toEqual([{ name: "Lock On", carrier: "B", side: "target", value: 1 }]);
  });

  test("control: the same AMR's own attack still gets Accurate", () => {
    const s = scene();
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "tg_accurate", carrier: "A", side: "attacker", value: 1 });
    expect(forecast.net).toBe(2);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
  });

  test("Invade does not fire the first weapon: its Loading stays loaded", () => {
    const s = scene();
    const { resolved } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(resolved.steps.filter((st) => st.op === "resource_set" && st.key === loadedKey(s))).toEqual([]);
  });

  test("control: the AMR's own attack does consume its Loading", () => {
    const s = scene();
    const { resolved } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(resolved.steps.filter((st) => st.op === "resource_set" && st.key === loadedKey(s)).length).toBe(1);
  });

  test("an NPC's Invade takes neither its first weapon's attack bonus nor its innate accuracy", () => {
    const s = arena([npc("A", "npcc_sniper", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    const first = s.combatants.A!.base.weapons![0]!;
    const systems = s.combatants.A!.base.systems!;
    // Non-hollow: the first weapon's own bonus differs from the Systems the tech attack should use.
    expect(first.attackBonus).toBeDefined();
    expect(first.attackBonus).not.toBe(systems);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.bonus).toBe(systems);
    expect(toHit.bonus).toBe(systems);
    expect(forecast.contributions.find((c) => c.kind === "weapon")).toBeUndefined();
    expect(toHit.statusAccuracy?.weapon ?? 0).toBe(0);
  });
});

/**
 * `projects/tech-attack-bonus-source.md`: a tech attack rolls the attacker's TECH ATTACK stat, not
 * the Grit a weapon attack rolls (Core, "[rules text omitted] bonus
 * instead of GRIT when you conduct electronic warfare"), and an NPC's is its SYSTEMS (Core, NPC
 * Quick Tech: "Invade: The NPC makes a SYSTEMS vs E-DEFENSE tech attack"). Each arm pairs with a
 * weapon-attack control from the same attacker, and the mech fixture is a Hydra (frame
 * `tech_attack` +1 in lancer-data) so Tech Attack (2) differs from both Grit (1) and raw Systems (1).
 */
describe("forecastAttack parity — a tech attack rolls Tech Attack / Systems", () => {
  const HYDRA = "mf_hydra";
  const target = () => mech("B", "mw_heavy_machine_gun", { pos: B });

  test("NPC Invade rolls its Systems: the T1 Sniper's +1, on both resolver and forecast", () => {
    const s = arena([npc("A", "npcc_sniper", { pos: A }), target()]);
    // lancer-data `npcc_sniper` stats.systems = [1, 3, 4]; no shipped class prints an `attack_bonus`.
    expect(s.combatants.A!.base.systems).toBe(1);
    expect(s.combatants.A!.base.attackBonus).toBe(0);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.bonus).toBe(1);
    expect(toHit.bonus).toBe(1);
  });

  test("control: the Sniper's weapon attack still rolls the weapon's own bonus", () => {
    const s = arena([npc("A", "npcc_sniper", { pos: A }), target()]);
    const first = s.combatants.A!.base.weapons![0]!;
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponInstanceKey(first) }, HIT);
    expect(forecast.bonus).toBe(first.attackBonus!);
    expect(toHit.bonus).toBe(first.attackBonus!);
  });

  test("mech Invade rolls its Tech Attack (Hydra: frame +1, Systems 1 = 2), not its Grit", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A, frame: HYDRA }), target()]);
    const base = s.combatants.A!.base;
    expect(base.techAttackBonus).toBe(2);
    expect(base.attackBonus).toBe(1);
    expect(base.systems).toBe(1);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.bonus).toBe(2);
    expect(toHit.bonus).toBe(2);
  });

  test("control: the same Hydra's weapon attack still rolls its Grit", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A, frame: HYDRA }), target()]);
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.bonus).toBe(1);
    expect(toHit.bonus).toBe(1);
  });

  test("a mech frozen before `techAttackBonus` existed keeps rolling its Grit, not its raw Systems, until respawned", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A, frame: HYDRA }), target()]);
    // Systems raised to 3 so the Grit fallback (1) is told apart from raw Systems and from Tech Attack (2).
    const { techAttackBonus: _dropped, ...rest } = s.combatants.A!.base;
    const legacyBase = { ...rest, systems: 3 };
    // Round-tripped through the stored-blob loader, as a saved world holding that mech would be.
    const stored = JSON.parse(JSON.stringify({ ...s, combatants: { ...s.combatants, A: { ...s.combatants.A!, base: legacyBase } } }));
    const legacy = unwrap(loadEncounter(stored, s.id));
    expect(legacy.combatants.A!.base.techAttackBonus).toBeUndefined();
    const { forecast, toHit } = parity(legacy, { attackerId: "A", targetId: "B", weapon: "act_invade", tech: true }, HIT);
    expect(forecast.bonus).toBe(1);
    expect(toHit.bonus).toBe(1);
  });
});

describe("forecastAttack parity — riders", () => {
  test("Invisible — the miss-chance facet (the coin comes up proceed, so the roll still records)", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Invisible"] })]);
    const { forecast, resolved } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, [2, ...HIT]);
    expect(forecast.riders.missChance).toBeDefined();
    expect(resolved.steps.some((x) => x.op === "miss_chance")).toBe(false);
  });

  test("a confer'd ally boon — t_spotter:1's Particularize gives an adjacent ally advantage on a Lock On'd target", () => {
    const s = arena([
      mech("A", "mw_heavy_machine_gun", { pos: A }),
      mech("S", "mw_heavy_machine_gun", { pos: squareCell(0, 1), talents: { t_spotter: 1 } }),
      mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Lock On"] }),
    ]);
    // Advantage rolls two d20s: the 10 (dropped) plus HIT's own leading 15 (kept); then HIT's d6 damage.
    const { forecast, toHit } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, [10, ...HIT]);
    expect(forecast.riders.advantage).toBe(true);
    expect(toHit.advantageDrop).toBeDefined();
  });

  test("a confer'd target-side boon — an adjacent Aegis's Guardian gives its ally −2 against a ranged shot, carried by the Aegis", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_assault", { pos: B }), npc("G", "npcc_aegis", { pos: squareCell(4, 0), optional: ["npcf_guardian_aegis"] })]);
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "npcf_guardian_aegis", carrier: "G", side: "target", value: -2 });
  });
  test("S3 reads S2.5's settled cover: Guardian upgrades an ally already in soft cover by −1, not −2", () => {
    const s = arena(
      [mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_assault", { pos: B }), npc("G", "npcc_aegis", { pos: squareCell(4, 0), optional: ["npcf_guardian_aegis"] })],
      [{ cell: squareCell(1, 0), cover: "soft" }],
    );
    const { forecast } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.cover).toBe("soft");
    expect(forecast.contributions).toContainEqual({ kind: "modifier", name: "npcf_guardian_aegis", carrier: "G", side: "target", value: -1 });
  });
});

describe("forecastAttack parity — damage mitigation", () => {
  test("Armor applies to a non-AP weapon (Drake)", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, frame: DRAKE })]);
    const { forecast, damage } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(damage.length).toBeGreaterThan(0);
    expect(forecast.damage!.armor).toBe(s.combatants.B!.base.armor);
    expect(forecast.damage!.armor).toBeGreaterThan(0);
    expect(forecast.damage!.perType[0]!.armor).toBe(forecast.damage!.armor);
  });

  test("AP ignores the same Armor", () => {
    const s = arena([mech("A", "mw_anti_materiel_rifle", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, frame: DRAKE })]);
    const { forecast, damage } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(damage.length).toBeGreaterThan(0);
    expect(forecast.damage!.ap).toBe(true);
    expect(forecast.damage!.armor).toBeGreaterThan(0);
    expect(forecast.damage!.perType[0]!.armor).toBe(0);
  });

  test("Shredded zeroes the target's Armor and is flagged", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, frame: DRAKE, statuses: ["Shredded"] })]);
    const { forecast, damage } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(damage.length).toBeGreaterThan(0);
    expect(forecast.damage!.armorIgnored).toBe(true);
    expect(forecast.damage!.armor).toBe(0);
  });

  test("Exposed doubles physical damage", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B, statuses: ["Exposed"] })]);
    const { forecast, damage } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.damage!.doubled).toBe(true);
    expect(forecast.damage!.perType[0]!.doubled).toBe(true);
    const step = damage[0]!;
    expect(step.preMitigation).toBe(2 * (step.dice.reduce((a, b) => a + b, 0) + step.bonus));
  });

  test("a resistant target — the Monstrosity's Tempered Hide resists kinetic", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_monstrosity", { pos: B, statuses: ["Tempered Hide: Kinetic"], optional: ["npcf_tempered_hide_monstrosity"] })]);
    const { forecast, damage } = parity(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") }, HIT);
    expect(forecast.damage!.perType[0]).toMatchObject({ type: "kinetic", resistant: true });
    expect(damage[0]!.resisted).toBe(true);
  });
});

describe("forecastAttack then maskAttackForecast — a real class-tier conferral, seen by a player", () => {
  test("the Aegis's Guardian shows as the feature sentinel with its −2 kept, and the hostile's numbers are unknown; the GM sees both", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_assault", { pos: B }), npc("G", "npcc_aegis", { pos: squareCell(4, 0), optional: ["npcf_guardian_aegis"] })]);
    const f = forecastAttack(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A"), overlay: MERGED });
    if ("illegal" in f) throw new Error(f.illegal);
    const player = maskAttackForecast(f, { state: s, viewerSlot: s.combatants.A!.controllerSlotId ?? null, role: "player" });
    const guardian = player.contributions.find((c) => c.carrier === "G")!;
    expect(guardian).toMatchObject({ name: UNDISCLOSED_FEATURE_NAME, value: -2 });
    expect(player.contributions.reduce((a, c) => a + c.value, 0)).toBe(player.net);
    expect(player.defence.value).toBe(FORECAST_UNKNOWN);
    expect(player.hitChance).toBe(FORECAST_UNKNOWN);
    // The attacker's own weapon tag is the player's to know.
    expect(player.contributions.find((c) => c.carrier === "A")!.name).toBe("tg_inaccurate");
    const gm = maskAttackForecast(f, { state: s, viewerSlot: null, role: "gm" });
    expect(gm).toEqual(f);
  });
});

describe("forecastAttack — illegal pairings return a reason instead of throwing", () => {
  test("an unknown weapon", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    expect(forecastAttack(s, { attackerId: "A", targetId: "B", weapon: "no_such_weapon", overlay: MERGED })).toMatchObject({ illegal: expect.stringContaining("no_such_weapon") });
  });

  test("a weapon System Trauma destroyed (selectWeapon would throw)", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A }), mech("B", "mw_heavy_machine_gun", { pos: B })]);
    const a = s.combatants["A"]!;
    const key = weaponInstanceKey(a.base.weapons![0]!);
    a.current.resources = { ...a.current.resources, [`destroyed:${key}`]: 1 };
    expect(forecastAttack(s, { attackerId: "A", targetId: "B", weapon: key, overlay: MERGED })).toMatchObject({ illegal: expect.stringContaining("destroyed") });
  });

  test("an unknown combatant", () => {
    const s = arena([mech("A", "mw_heavy_machine_gun", { pos: A })]);
    expect(forecastAttack(s, { attackerId: "A", targetId: "nobody", overlay: MERGED })).toMatchObject({ illegal: expect.stringContaining("nobody") });
  });
});

describe("toHitChance — exact against brute-force enumeration", () => {
  /** Enumerate every die combination directly, as a second derivation of the same probability. */
  function brute({ net, bonus, defence, advantage }: { net: number; bonus: number; defence: number; advantage: boolean }): { hit: number; crit: number } {
    const n = Math.abs(net);
    let hit = 0;
    let crit = 0;
    let count = 0;
    const d20s = advantage ? Array.from({ length: 400 }, (_, i) => Math.max((i % 20) + 1, Math.floor(i / 20) + 1)) : Array.from({ length: 20 }, (_, i) => i + 1);
    const pools: number[] = [];
    for (let i = 0; i < 6 ** n; i++) {
      let best = 0;
      for (let d = 0, x = i; d < n; d++, x = Math.floor(x / 6)) best = Math.max(best, (x % 6) + 1);
      pools.push(net >= 0 ? best : -best);
    }
    for (const d of d20s) {
      for (const p of pools) {
        count++;
        const t = d + bonus + p;
        if (t >= defence) {
          hit++;
          if (t >= 20) crit++;
        }
      }
    }
    return { hit: hit / count, crit: crit / count };
  }
  for (const [net, bonus, defence, advantage] of [[0, 2, 10, false], [1, 1, 12, false], [-2, 3, 8, false], [3, 0, 15, true], [-1, 5, 20, true]] as const) {
    test(`net ${net}, bonus ${bonus}, defence ${defence}, advantage ${advantage}`, () => {
      const got = toHitChance({ net, bonus, defence, advantage, noCrits: false });
      const want = brute({ net, bonus, defence, advantage });
      expect(got.hit).toBeCloseTo(want.hit, 12);
      expect(got.crit).toBeCloseTo(want.crit, 12);
    });
  }
  test("noCrits zeroes crit and leaves hit", () => {
    const got = toHitChance({ net: 2, bonus: 4, defence: 10, advantage: false, noCrits: true });
    expect(got.crit).toBe(0);
    expect(got.hit).toBeCloseTo(brute({ net: 2, bonus: 4, defence: 10, advantage: false }).hit, 12);
  });
});

/** The state mid-turn for `id`, so reaction offers open (they open only in sequenced combat). */
function acting(state: EncounterState, id: string): EncounterState {
  const turn = { ...state, activation: { ...state.activation, activeSide: sideOf(state.combatants[id]!) } };
  return unwrap(applyEncounter(turn, { type: "activate_unit", actorId: "gm", combatantId: id })).state;
}

/** Whether an interactive resolve of the intent halts for a reaction: proves the board's reaction is live. */
function asksReaction(state: EncounterState, args: Omit<ForecastAttackArgs, "overlay">, dice: number[]): string | undefined {
  const intent: RequestAttack = { type: "request_attack", attacker: args.attackerId, target: { kind: "unit", id: args.targetId }, accuracy: args.accuracy ?? 0, ...(args.weapon !== undefined ? { weapon: args.weapon } : {}) };
  const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay: MERGED, interactive: true } });
  return r.kind === "needs_decision" ? r.who : undefined;
}

describe("forecastAttack parity — boards with reactions (F-TH1: the forecast declines every prompt, as the non-interactive resolve does)", () => {
  test("a target holding Hunker Down (an outcome replacement): the hit forecasts as if declined", () => {
    const s = acting(arena([mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_assault", { pos: B })]), "A");
    const args = { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") };
    expect(asksReaction(s, args, HIT)).toBe("B");
    parity(s, args, HIT);
  });

  test("a target holding Barrel Roll (an outcome replacement that would turn the hit into a miss)", () => {
    const s = acting(arena([mech("A", "mw_heavy_machine_gun", { pos: A }), npc("B", "npcc_ace", { pos: B })]), "A");
    const args = { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") };
    expect(asksReaction(s, args, HIT)).toBe("B");
    const { toHit } = parity(s, args, HIT);
    expect(toHit.result).not.toBe("miss");
  });

  test("a bystander holding a reaction to the declaration (Stasis Bolt's Interdiction Point): asked before the roll, declined, nothing changes", () => {
    const base = mech("C", "mw_heavy_machine_gun", { pos: squareCell(3, 2), statuses: ["Stasis Bolt Charged"] });
    const bolt = { ...base, base: { ...base.base, equippedSystems: [{ id: "ms_stasis_bolt", instanceId: "system:0", name: "Stasis Bolt" }] } };
    const s = acting(arena([npc("A", "npcc_assault", { pos: A }), bolt, mech("B", "mw_heavy_machine_gun", { pos: B })]), "A");
    const args = { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A") };
    expect(asksReaction(s, args, HIT)).toBe("C");
    parity(s, args, HIT);
  });
});

describe("forecastAttack parity — an area attack, per caught target (5.3)", () => {
  test("a six-target Blast: each caught target's forecast matches its own to_hit step", () => {
    const center = squareCell(6, 6);
    const around: Cell[] = [squareCell(5, 6), squareCell(7, 6), squareCell(6, 5), squareCell(5, 5), squareCell(7, 7), squareCell(6, 8)];
    // Soft cover between the blast's center and T5, off the attacker's own line to it: a Blast
    // measures cover from its center (Core p.64), so T5 is covered and the forecast must say so.
    const s = arena([mech("A", "mw_rocket_propelled_grenade", { pos: squareCell(0, 8) }), ...around.map((pos, i) => npc(`T${i}`, "npcc_assault", { pos }))], [{ cell: squareCell(6, 7), cover: "soft" }]);
    const weapon = weaponOf(s, "A");
    const forecasts = forecastAreaAttack(s, { attackerId: "A", weapon, cell: center, overlay: MERGED });
    expect(forecasts.map((f) => f.targetId)).toEqual(around.map((_, i) => `T${i}`));
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "cell", cell: center }, weapon, accuracy: 0 };
    const r = resolve({ state: s, intent, input: diceInputSource(scriptedDiceSource([3, 3, ...Array(30).fill(3)])), actorId: "authority", effects: { overlay: MERGED } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    for (const { targetId, forecast: f } of forecasts) {
      if ("illegal" in f) throw new Error(f.illegal);
      const toHit = r.steps.find((st): st is ToHitStep => st.op === "to_hit" && st.target === targetId)!;
      const sa = toHit.statusAccuracy!;
      expect(f.net).toBe(sa.intent + sa.attacker + sa.target + (sa.cover ?? 0) + (sa.weapon ?? 0));
      expect(f.cover).toBe(toHit.cover ?? "none");
      expect(f.defence.value).toBe(toHit.defense);
      expect(f.bonus).toBe(toHit.bonus);
    }
    const t5 = forecasts.find((f) => f.targetId === "T5")!.forecast;
    expect("illegal" in t5 ? undefined : t5.cover).toBe("soft");
  });

  test("a target the area does not catch is illegal, not forecast as a single-target shot", () => {
    const s = arena([mech("A", "mw_rocket_propelled_grenade", { pos: A }), npc("B", "npcc_assault", { pos: squareCell(9, 9) })]);
    expect(forecastAttack(s, { attackerId: "A", targetId: "B", weapon: weaponOf(s, "A"), cell: squareCell(3, 0), overlay: MERGED })).toEqual({ illegal: "Assault is not caught by the area" });
  });
});
