/**
 * Entry test — `mw_assault_cannon` (Drake LL1, Main Cannon, Range 8, 1d6+2 Kinetic, Overkill, Heat 1
 * (Self)): "You can spin up this weapon's barrels as a quick action. While spinning, it gains
 * RELIABLE 3, but you become SLOWED. You can end this effect as a protocol."
 *
 * The carrier is a real spawned Drake whose Main mount holds the cannon, so the two granted rows
 * (`mw_assault_cannon:0` Spin Up, `:1` Cease Spin-Up) come off lancer-data's profile actions, and
 * the profiles are the frozen ones. Everything runs through `refereeIntent`, the room's wall. The
 * discriminating case is a missed shot: Reliable 3 deals 3 on a miss only while spun up.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, weaponInstanceKey, type Combatant, type EncounterCommand, type EncounterState, type PilotData } from "@lancer-vtt/domain";
import type { GenericResolutionIntent, OverlayEntry, RawWeapon, RefereePlan } from "@lancer-vtt/rules";
import { enumerateActions, freezeWeaponProfile, refereeIntent, scriptedDiceSource, SEED_OVERLAY, selectProfileByState, spawnMech } from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";
import { ASSAULT_CANNON_SPUN_UP } from "./assault-cannon";

const ENTITY_ID = "mw_assault_cannon";
const SPIN_UP = `${ENTITY_ID}:0`;
const CEASE = `${ENTITY_ID}:1`;
const STANDARD = `${ENTITY_ID}__standard`;
const SPIN_UP_MODE = `${ENTITY_ID}__spin_up_mode`;

const compendium = loadCoreCompendium();
const overlay: Record<string, OverlayEntry> = {
  ...SEED_OVERLAY,
  [ENTITY_ID]: loadEntry(ENTITY_ID),
  [ASSAULT_CANNON_SPUN_UP]: loadEntry(ASSAULT_CANNON_SPUN_UP),
};
const ctx = (dice: number[] = []) => ({ actorId: "authority", dice: scriptedDiceSource(dice), overlay, checkpointConsumers: [] });
const apply = (s: EncounterState, cmd: EncounterCommand): EncounterState => unwrap(applyEncounter(s, cmd)).state;

function drake(): Combatant {
  const pilot = {
    id: "p-drake",
    callsign: "Drake",
    name: "Drake",
    level: 1,
    mechSkills: { hull: 0, agi: 0, sys: 0, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Drake", frameId: "mf_drake", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: ENTITY_ID, modId: null }] }], systems: [] }] }],
    owner: "actor-1",
  } as unknown as PilotData;
  const r = spawnMech({ combatantId: "D", pilotData: pilot, mechIdx: 0, compendium, overlay });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, pos: squareCell(0, 0) };
}

/** The Drake's turn has begun; the target stands 4 spaces off with Evasion 30, so every shot misses. */
function onTurn(): EncounterState {
  const s = arena(drake(), combatant("T", { allegiance: "npc", pos: squareCell(4, 0), evasion: 30, maxHp: 30 }));
  return apply(s, { type: "activate_unit", actorId: "gm", combatantId: "D" });
}

const cannonKey = (s: EncounterState): string => weaponInstanceKey(s.combatants.D!.base.weapons!.find((w) => w.id === ENTITY_ID)!);

function fire(s: EncounterState, profile?: string): RefereePlan {
  const intent: RequestAttack = { type: "request_attack", attacker: "D", target: { kind: "unit", id: "T" }, weapon: cannonKey(s), accuracy: 0, ...(profile !== undefined ? { profile } : {}) };
  return refereeIntent(s, intent as GenericResolutionIntent, ctx([2, 3]));
}
const activate = (s: EncounterState, action: string): RefereePlan => refereeIntent(s, { type: "request_activate", actor: "D", action } as RequestActivate as GenericResolutionIntent, ctx());

const settled = (plan: RefereePlan): EncounterState => {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  return plan.finalState;
};
const statusNames = (s: EncounterState): string[] => s.combatants.D!.statuses.map((x) => x.name).sort();
const actionsLeft = (s: EncounterState): number => (s.activation.turn.phase === "acting" ? s.activation.turn.budget.actions : NaN);
const targetHp = (s: EncounterState): number => s.combatants.T!.current.hp;

describe("mw_assault_cannon — Spin Up gates the Reliable 3 profile and Slows the mech; Cease Spin-Up ends both", () => {
  test("the spawn freezes both profiles and mints the two profile actions as granted rows", () => {
    const d = drake();
    const cannon = d.base.weapons!.find((w) => w.id === ENTITY_ID)!;
    expect(cannon.reliable).toBe(0);
    expect(cannon.profiles!.map((p) => [p.id, p.reliable])).toEqual([
      [STANDARD, 0],
      [SPIN_UP_MODE, 3],
    ]);
    const rows = enumerateActions({ combatant: d, compendium, overlay, state: onTurn() }).filter((r) => r.id === SPIN_UP || r.id === CEASE);
    expect(rows.map((r) => [r.id, r.name, r.cost, r.conditionUnmet])).toEqual([
      [SPIN_UP, "Spin Up Assault Cannon", "Quick", false],
      [CEASE, "Cease Spin-Up", "Protocol", true],
    ]);
  });

  test("spun down: a miss deals nothing (no Reliable), and naming Spin-Up Mode is refused", () => {
    const s = onTurn();
    expect(targetHp(settled(fire(s)))).toBe(30);
    const named = fire(s, SPIN_UP_MODE);
    expect(named.rejection?.message).toContain("can't fire Spin-Up Mode");
    expect(targetHp(settled(fire(s, STANDARD)))).toBe(30);
  });

  test("Spin Up spends the Quick action and plants the marker and Slowed, sourced by the weapon", () => {
    const before = onTurn();
    const s = settled(activate(before, SPIN_UP));
    expect(statusNames(s)).toEqual([ASSAULT_CANNON_SPUN_UP, "Slowed"]);
    expect(s.combatants.D!.statuses.find((x) => x.name === "Slowed")).toMatchObject({ source: ENTITY_ID, expiry: { kind: "until_removed" } });
    expect(actionsLeft(before) - actionsLeft(s)).toBe(1);
    const rows = enumerateActions({ combatant: s.combatants.D!, compendium, overlay, state: s }).filter((r) => r.id === SPIN_UP || r.id === CEASE);
    expect(rows.map((r) => [r.id, r.conditionUnmet])).toEqual([
      [SPIN_UP, true],
      [CEASE, false],
    ]);
  });

  test("spun up: the same miss deals Reliable 3, and naming Standard is refused", () => {
    const s = settled(activate(onTurn(), SPIN_UP));
    expect(targetHp(settled(fire(s)))).toBe(27);
    expect(targetHp(settled(fire(s, SPIN_UP_MODE)))).toBe(27);
    expect(fire(s, STANDARD).rejection?.message).toContain("can't fire Standard");
  });

  test("Cease Spin-Up removes the marker and its Slowed; the next miss deals nothing again", () => {
    let s = settled(activate(onTurn(), SPIN_UP));
    s = settled(activate(s, CEASE));
    expect(statusNames(s)).toEqual([]);
    expect(targetHp(settled(fire(s)))).toBe(30);
  });

  test("Cease Spin-Up leaves a Slowed an enemy gave", () => {
    let s = onTurn();
    s = { ...s, combatants: { ...s.combatants, D: { ...s.combatants.D!, statuses: [{ name: "Slowed", expiry: { kind: "until_removed" }, source: "T" }] } } };
    s = settled(activate(s, SPIN_UP));
    s = settled(activate(s, CEASE));
    expect(statusNames(s)).toEqual(["Slowed"]);
  });

  test("control: without the entry, Spin-Up Mode is a free pick again (the pre-fix behaviour)", () => {
    const bare = { ...overlay };
    delete bare[ENTITY_ID];
    const s = onTurn();
    const intent: RequestAttack = { type: "request_attack", attacker: "D", target: { kind: "unit", id: "T" }, weapon: cannonKey(s), accuracy: 0, profile: SPIN_UP_MODE };
    const plan = refereeIntent(s, intent as GenericResolutionIntent, { ...ctx([2, 3]), overlay: bare });
    expect(targetHp(settled(plan))).toBe(27);
  });
});

describe("mw_leviathan_heavy_assault_cannon — the same Spin-Up shape", () => {
  const LEVIATHAN = "mw_leviathan_heavy_assault_cannon";
  const levOverlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [LEVIATHAN]: loadEntry(LEVIATHAN) };

  test("the marker selects Spin-Up Mode (Reliable 5); without it, Standard fires", () => {
    const weapon = freezeWeaponProfile(compendium.getById("weapon", LEVIATHAN) as RawWeapon, LEVIATHAN, "0:0");
    const marker = (loadEntry(LEVIATHAN).effects[0] as { select: { status: string } }).select.status;
    const at = (statuses: Combatant["statuses"]) => {
      const state = arena(combatant("L", { weapons: [weapon], statuses }));
      return selectProfileByState({ state, actorId: "L", weapon, overlay: levOverlay });
    };
    expect(at([])).toMatchObject({ id: `${LEVIATHAN}__standard`, reliable: 0 });
    expect(at([{ name: marker, expiry: { kind: "until_removed" }, source: LEVIATHAN }])).toMatchObject({ id: `${LEVIATHAN}__spin_up_mode`, reliable: 5 });
  });
});
