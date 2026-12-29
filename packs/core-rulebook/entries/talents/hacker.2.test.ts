/**
 * Entry test — `t_hacker:2` (Hacker rank 2, SAFE_CRACKER): "Gain the following options for INVADE."
 *
 * JAM COCKPIT: "Characters may not MOUNT or DISMOUNT your target until the cockpit is fixed with a
 * successful ENGINEERING check as a full action."
 * DISABLE LIFE SUPPORT: "Your target receives +1 Difficulty on all saves until the life-support
 * system is rebooted with a successful SYSTEMS check as a quick action."
 * HACK/SLASH: "Your target cannot benefit from or take QUICK or FULL TECH actions until the mech is
 * either SHUT DOWN or its core computer is rebooted with a successful SYSTEMS check as a quick
 * action."
 *
 * Whiz carries the talent where a talent lives, `base.pilotEffectIds`, and invades Ronin, a real
 * spawned mech (so it has a pilot to Dismount), through the real referee. Each status's clear is
 * Ronin's own `request_activate "<status>#<clause name>"`. Hack/Slash's walls are `statusLegality.ts`'s actor wall
 * (rung by the room's gate ladder; the real-room proof is `cli/proofs/invade-options.test.ts`) and
 * the benefit wall `refereeIntent` rings for Bolster. Jam Cockpit's wall is `pilotBridge.ts`'s, read
 * by the Mount, Dismount and Ride legality checks every path goes through.
 *
 * Wrong carrier: Plain, without the talent, is offered Fragment Signal only, and a pre-answered
 * SAFE_CRACKER option from Plain is refused before the dice.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type PilotData, type ResolvedStep, type SaveStep } from "@lancer-vtt/domain";
import {
  checkActorStatusLegality,
  checkDismountLegality,
  checkEjectLegality,
  checkMountLegality,
  checkRideLegality,
  gatherInvadeOptions,
  interpretEffect,
  refereeIntent,
  scriptedDiceSource,
  SEED_OVERLAY,
  shutDownSteps,
  spawnMech,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const TALENT = "t_hacker:2";
const HACK_SLASH = "Hack/Slash";
const JAM_COCKPIT = "Jam Cockpit";
const DISABLE_LIFE_SUPPORT = "Disable Life Support";
const OPTION = `${TALENT}#hack_slash`;

const OVERLAY: LoadedOverlay = {
  ...SEED_OVERLAY,
  [TALENT]: loadEntry(TALENT),
  [HACK_SLASH]: loadEntry(HACK_SLASH),
  [JAM_COCKPIT]: loadEntry(JAM_COCKPIT),
  [DISABLE_LIFE_SUPPORT]: loadEntry(DISABLE_LIFE_SUPPORT),
};

const compendium = loadCoreCompendium();

/** Ronin: a real spawned Everest (Systems 1, Engineering 2, Hull 0) on the hostile side. */
function ronin(): Combatant {
  const pilot: PilotData = {
    id: "p-ronin",
    callsign: "Ronin",
    name: "Ronin",
    level: 2,
    mechSkills: { hull: 0, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Ronin", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems: [] }] }],
    owner: "actor-1",
  };
  const r = spawnMech({ combatantId: "Ronin", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  const c = { ...r.value, name: "Ronin", base: { ...r.value.base, allegiance: "npc" as const } };
  expect([c.base.systems, c.base.engineering, c.base.hull, c.base.edef]).toEqual([1, 2, 0, 9]);
  return c;
}

/** Whiz (the hacker, or Plain without the talent), Ronin and Ally (Ronin's side), placed in Sensors. */
function field(hacker: "Whiz" | "Plain" = "Whiz"): EncounterState {
  const whiz = combatant(hacker, { edef: 8, ...(hacker === "Whiz" ? { pilotEffectIds: [TALENT] } : {}) });
  whiz.base.sensors = 10;
  const ally = combatant("Ally", { allegiance: "npc", kind: "mech" });
  ally.base.sensors = 10;
  let s = arena(whiz, ronin(), ally);
  for (const [id, x] of [[hacker, 0], ["Ronin", 3], ["Ally", 4]] as const) {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, 0) })).state;
  }
  return s;
}

const invade = (attacker: string, choices?: Record<string, string>): RequestAttack => ({
  type: "request_attack",
  attacker,
  target: { kind: "unit", id: "Ronin" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  ...(choices ? { choices } : {}),
});

function referee(state: EncounterState, intent: RequestAttack | RequestActivate, dice: number[] = []) {
  const actorId = intent.type === "request_attack" ? intent.attacker : intent.actor;
  return refereeIntent(state, intent, { actorId, dice: scriptedDiceSource(dice), overlay: OVERLAY, checkpointConsumers: [] });
}

/** Whiz's Invade on Ronin with SAFE_CRACKER option `key` (d20 10 + 2 vs E-Defense 9, a hit). */
function invaded(key: string): EncounterState {
  const plan = referee(field(), invade("Whiz", { invade_option: `${TALENT}#${key}` }), [10]);
  if (plan.rejection) throw new Error(plan.rejection.message);
  return plan.finalState;
}

const hackSlashed = () => invaded("hack_slash");

const has = (state: EncounterState, id: string, status = HACK_SLASH) => state.combatants[id]!.statuses.some((s) => s.name === status);

/** Each status's clear, activated `<status>#<name>`. */
const CLEAR: Record<string, string> = {
  [HACK_SLASH]: `${HACK_SLASH}#Reboot core computer`,
  [JAM_COCKPIT]: `${JAM_COCKPIT}#Fix cockpit`,
  [DISABLE_LIFE_SUPPORT]: `${DISABLE_LIFE_SUPPORT}#Reboot life support`,
};

/** Ronin's own clear of `status`, with one d20. */
const clear = (state: EncounterState, status: string, d20: number) =>
  referee(state, { type: "request_activate", actor: "Ronin", action: CLEAR[status]! }, [d20]).finalState;

describe("SAFE_CRACKER — Hack/Slash", () => {
  test("Invade with Hack/Slash plants a tech-caused Hack/Slash on Ronin", () => {
    const state = hackSlashed();
    expect(state.combatants.Ronin!.statuses.find((s) => s.name === HACK_SLASH)).toMatchObject({ cause: "tech" });
    expect(state.combatants.Ronin!.current.heat).toBe(2);
  });

  test("Ronin can't take tech actions; its other actions stay legal", () => {
    const state = hackSlashed();
    expect(checkActorStatusLegality({ state, actor: "Ronin", tech: true, actionId: "quick_tech" }).ok).toBe(false);
    expect(checkActorStatusLegality({ state, actor: "Ronin", actionId: "full_tech", tech: true }).ok).toBe(false);
    expect(checkActorStatusLegality({ state, actor: "Ronin", actionId: "skirmish", isAttack: true, weapon: "mw_any" }).ok).toBe(true);
    expect(checkActorStatusLegality({ state, actor: "Whiz", tech: true, actionId: "quick_tech" }).ok).toBe(true);
  });

  test("an ally's Bolster on Ronin is refused before the dice", () => {
    const plan = referee(hackSlashed(), { type: "request_activate", actor: "Ally", action: "act_bolster", target: "Ronin" });
    expect(plan.rejection?.message).toContain("Hack/Slashed");
    expect(referee(field(), { type: "request_activate", actor: "Ally", action: "act_bolster", target: "Ronin" }).rejection).toBeUndefined();
  });

  test("Ronin's reboot clears it on a SYSTEMS 10+ (9 + 1), and a failed reboot (8 + 1) keeps it", () => {
    expect(has(clear(hackSlashed(), HACK_SLASH, 9), "Ronin")).toBe(false);
    expect(has(clear(hackSlashed(), HACK_SLASH, 8), "Ronin")).toBe(true);
  });

  test("only Ronin may reboot it", () => {
    expect(referee(hackSlashed(), { type: "request_activate", actor: "Ally", action: CLEAR[HACK_SLASH]! }, [20]).rejection?.message).toContain("does not carry");
  });

  test("Shut Down clears it, and the other two", () => {
    for (const [key, status] of [["hack_slash", HACK_SLASH], ["jam_cockpit", JAM_COCKPIT], ["disable_life_support", DISABLE_LIFE_SUPPORT]] as const) {
      const removed = shutDownSteps(invaded(key), "Ronin").filter((s: ResolvedStep) => s.op === "status_remove");
      expect(removed.map((s) => (s as { status: string }).status)).toContain(status);
    }
  });
});

describe("SAFE_CRACKER — Jam Cockpit", () => {
  const ADJACENT = squareCell(3, 1);

  /** Ronin left Unpiloted, its pilot P adjacent: what Mount reads. */
  function unpiloted(state: EncounterState): EncounterState {
    const pilot = combatant("P", { kind: "pilot", allegiance: "npc", pos: ADJACENT });
    let s = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: pilot })).state;
    const r = s.combatants.Ronin!;
    s = { ...s, combatants: { ...s.combatants, Ronin: { ...r, statuses: [...r.statuses, { name: "Unpiloted", partner: "P", expiry: { kind: "until_removed" } }] } } };
    return s;
  }

  test("no one may Dismount or Mount the jammed mech", () => {
    const jammed = invaded("jam_cockpit");
    expect(checkDismountLegality(jammed, "Ronin", ADJACENT)).toMatchObject({ ok: false, error: expect.stringContaining("cockpit is jammed") });
    expect(checkMountLegality(unpiloted(jammed), "P", "Ronin")).toMatchObject({ ok: false, error: expect.stringContaining("cockpit is jammed") });
    expect(checkDismountLegality(field(), "Ronin", ADJACENT).ok).toBe(true);
    expect(checkMountLegality(unpiloted(field()), "P", "Ronin").ok).toBe(true);
  });

  test("an allied pilot may not Ride onto it", () => {
    const rider = combatant("Rider", { kind: "pilot", allegiance: "npc", pos: ADJACENT });
    const add = (s: EncounterState) => unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: rider })).state;
    expect(checkRideLegality(add(invaded("jam_cockpit")), "Rider", "Ronin").ok).toBe(false);
    expect(checkRideLegality(add(field()), "Rider", "Ronin").ok).toBe(true);
  });

  test("Eject stays legal", () => {
    expect(checkEjectLegality(invaded("jam_cockpit"), "Ronin", squareCell(3, 3)).ok).toBe(true);
  });

  test("Ronin's ENGINEERING full action fixes it on 10+ (8 + 2), not on 7 + 2", () => {
    expect(has(clear(invaded("jam_cockpit"), JAM_COCKPIT, 8), "Ronin", JAM_COCKPIT)).toBe(false);
    expect(has(clear(invaded("jam_cockpit"), JAM_COCKPIT, 7), "Ronin", JAM_COCKPIT)).toBe(true);
  });
});

describe("SAFE_CRACKER — Disable Life Support", () => {
  const save = (steps: readonly ResolvedStep[]) => steps.find((s): s is SaveStep => s.op === "save")!;

  test("Ronin's HULL save takes +1 Difficulty", () => {
    const state = invaded("disable_life_support");
    // d20 12, then the Difficulty d6 (4): 12 + Hull 0 - 4 = 8, a failed save that 12 alone would pass.
    const r = interpretEffect([{ op: "force_save", stat: "hull", dc: 10, actor: "target" }], {
      state,
      actors: { self: "Whiz", attacker: "Whiz", target: "Ronin" },
      dice: scriptedDiceSource([12, 4]),
      overlay: OVERLAY,
    });
    expect(save(r.steps)).toMatchObject({ actor: "Ronin", d20: 12, accuracy: -4, result: "fail" });
  });

  test("the reboot, a SYSTEMS check, takes no Difficulty and clears it on 10+ (9 + 1)", () => {
    const state = invaded("disable_life_support");
    const plan = referee(state, { type: "request_activate", actor: "Ronin", action: CLEAR[DISABLE_LIFE_SUPPORT]! }, [9]);
    const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
    expect(save(steps)).toMatchObject({ against: "systems", d20: 9, accuracy: 0, total: 10, result: "pass" });
    expect(has(plan.finalState, "Ronin", DISABLE_LIFE_SUPPORT)).toBe(false);
    expect(has(clear(invaded("disable_life_support"), DISABLE_LIFE_SUPPORT, 8), "Ronin", DISABLE_LIFE_SUPPORT)).toBe(true);
  });
});

describe("SAFE_CRACKER — the wrong carrier", () => {
  test("an attacker without t_hacker:2 is offered no SAFE_CRACKER option", () => {
    expect(gatherInvadeOptions(field(), "Whiz", OVERLAY).map((o) => o.id)).toEqual([`${TALENT}#jam_cockpit`, `${TALENT}#disable_life_support`, OPTION]);
    expect(gatherInvadeOptions(field("Plain"), "Plain", OVERLAY)).toEqual([]);
  });

  test("its pre-answered Hack/Slash is refused before the dice", () => {
    const plan = referee(field("Plain"), invade("Plain", { invade_option: OPTION }));
    expect(plan.rejection?.message).toContain(`has no invade option "${OPTION}"`);
  });
});
