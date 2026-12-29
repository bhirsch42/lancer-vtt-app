/**
 * Entry test — `ms_tracking_bug`, Quick Tech: "Make a tech attack against a character within
 * Sensors. On a hit, you know their exact location, HP, Structure, and Speed for the duration. They
 * can't Hide and you ignore their Invisible status. To remove the tracking drone, they must succeed
 * on an Engineering check as a quick action; otherwise it deactivates at the end of the scene."
 *
 * Hunter carries the system through a real `spawnMech` and fires its frozen `ms_tracking_bug:0`
 * through the real referee. Prey is Invisible, so the first shot draws Invisible's coin (a d2
 * before the d20); a script with no coin face fails if a coin is drawn.
 */
import { describe, expect, test } from "bun:test";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { applyEncounter, squareCell, type Combatant, type EncounterState, type PilotData, type ResolvedStep, type WeaponProfile } from "@lancer-vtt/domain";
import {
  checkHideCover,
  diceInputSource,
  statusCleanupSteps,
  refereeIntent,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMech,
  type LoadedOverlay,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry } from "../_helpers/test-helpers";

const SYSTEM = "ms_tracking_bug";
const BUG = "Tracking Bug";
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SYSTEM]: loadEntry(SYSTEM), [BUG]: loadEntry(BUG) };

const compendium = loadCoreCompendium();

function hunter(systems: string[]): Combatant {
  const pilot: PilotData = {
    id: "p-hunter",
    callsign: "Hunter",
    name: "Hunter",
    level: 2,
    mechSkills: { hull: 0, agi: 0, sys: 2, eng: 0 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [{ id: "m1", name: "Hunter", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0, loadouts: [{ id: "l1", name: "Default", mounts: [], systems }] }],
    owner: "actor-1",
  };
  const r = spawnMech({ combatantId: "Hunter", pilotData: pilot, mechIdx: 0, compendium });
  if (!r.ok) throw new Error(`spawn failed: ${r.error}`);
  return { ...r.value, name: "Hunter" };
}

const RIFLE: WeaponProfile = { id: "mw_test_rifle", name: "Test Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 };

/** Hunter and Ally against Prey (Invisible, Engineering 1), in Sensors and line of sight. */
function field(systems = [SYSTEM]): EncounterState {
  const prey = combatant("Prey", { allegiance: "npc", kind: "mech", edef: 8, evasion: 8, statuses: [{ name: "Invisible", expiry: { kind: "until_removed" } }] });
  prey.base.engineering = 1;
  const ally = combatant("Ally", { weapons: [RIFLE] });
  let s = arena(hunter(systems), prey, ally);
  for (const [id, x] of [["Hunter", 0], ["Prey", 3], ["Ally", 1]] as const) {
    s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: id, to: squareCell(x, 0) })).state;
  }
  return s;
}

const bugShot: RequestAttack = { type: "request_attack", attacker: "Hunter", target: { kind: "unit", id: "Prey" }, accuracy: 0, tech: true, weapon: `${SYSTEM}:0` };

function referee(state: EncounterState, intent: RequestAttack | RequestActivate, dice: number[]) {
  const actorId = intent.type === "request_attack" ? intent.attacker : intent.actor;
  return refereeIntent(state, intent, { actorId, dice: scriptedDiceSource(dice), overlay: OVERLAY, checkpointConsumers: [] });
}

/** Hunter's bug lands: the coin's proceed face (2), then a d20 of 15 against E-Defense 8. */
function bugged(): { state: EncounterState; steps: ResolvedStep[] } {
  const plan = referee(field(), bugShot, [2, 15]);
  if (plan.rejection) throw new Error(plan.rejection.message);
  const steps = plan.entries.flatMap((e) => (e.command.type === "apply_resolved" ? e.command.steps : []));
  return { state: plan.finalState, steps };
}

const hasBug = (state: EncounterState) => state.combatants.Prey!.statuses.find((s) => s.name === BUG);

/** `attacker`'s shot at Prey, through `resolve()` (no room gates). */
function shot(state: EncounterState, dice: number[], intent: Partial<RequestAttack> & { attacker: string }): ResolvedStep[] {
  const r = resolve({
    state,
    intent: { type: "request_attack", target: { kind: "unit", id: "Prey" }, accuracy: 0, weapon: "mw_test_rifle", ...intent },
    input: diceInputSource(scriptedDiceSource(dice)),
    actorId: "authority",
    effects: { overlay: OVERLAY },
  });
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r.steps;
}

describe("Tracking Bug", () => {
  test("a hit reveals Prey in full and plants a scene-long bug sourced by Hunter", () => {
    const { state, steps } = bugged();
    expect(steps.find((s) => s.op === "disclosure_set")).toMatchObject({ target: "Prey", disclosure: "full" });
    expect(hasBug(state)).toMatchObject({ source: "Hunter", expiry: { kind: "scene" } });
    expect(statusCleanupSteps(state, { kind: "scene_end" })).toEqual(expect.arrayContaining([expect.objectContaining({ target: "Prey", status: BUG })]));
  });

  test("Hunter's next shot at the Invisible Prey skips the coin; Ally's still rolls it", () => {
    const { state } = bugged();
    expect(shot(state, [15], bugShot).some((s) => s.op === "miss_chance")).toBe(false);
    expect(shot(state, [1], { attacker: "Ally" })).toEqual([{ op: "miss_chance", attacker: "Ally", target: "Prey", coin: 1, chance: 0.5 }]);
  });

  test("a hit strips Hidden", () => {
    const hidden = field();
    hidden.combatants.Prey!.statuses.push({ name: "Hidden", expiry: { kind: "until_removed" } });
    const steps = shot(hidden, [2, 15], bugShot);
    expect(steps).toEqual(expect.arrayContaining([expect.objectContaining({ op: "status_remove", target: "Prey", status: "Hidden" })]));
  });

  test("Prey can't Hide while bugged, even Invisible", () => {
    expect(checkHideCover(field(), "Prey").ok).toBe(true);
    expect(checkHideCover(bugged().state, "Prey")).toMatchObject({ ok: false, error: expect.stringContaining("tracking bug") });
  });

  test("Prey's ENGINEERING quick action removes it on 10+ (9 + 1), not on 8 + 1", () => {
    const remove: RequestActivate = { type: "request_activate", actor: "Prey", action: `${BUG}#Remove tracking bug` };
    expect(hasBug(referee(bugged().state, remove, [9]).finalState)).toBeUndefined();
    expect(hasBug(referee(bugged().state, remove, [8]).finalState)).toBeDefined();
  });
});

describe("Tracking Bug — the wrong carrier", () => {
  test("a mech without the system can't fire it", () => {
    expect(referee(field([]), bugShot, [2, 15]).rejection?.message).toContain(`"${SYSTEM}:0" is not a legal tech-attack weapon id`);
  });
});
