/**
 * Entry test — `ms_lotus_projector` (Swallowtail LL1, `tg_invisible`): "This scout drone can be
 * deployed to a space within Sensors and line of sight, where it emits a Burst 2 field … Hostile
 * characters cannot Hide in the area … Hostile characters can't benefit from being Invisible while in
 * the affected area. You can recall and redeploy your scout drone as a quick action."
 * `deployables[0]`: Drone, Size 0.5, 5 HP, 10 Evasion, 10 E-Defense.
 *
 * **Scope** (`ll1-drones` 3.4): the deploy row off a hand-built `equippedSystems` carrier, the
 * Invisible drone, and the field's two static facets through a real attack and a real Hide; and
 * (4.4) the field's reveal and its turn-end Hidden strip through the referee: a real deploy
 * (`refereeIntent`), real turns (`refereeCommand`) and a real move (`refereeMove`). The real `spawnMech` mint lives in
 * `packages/rules/src/encounter/lotusProjectorRealSpawn.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, hasStatus, squareCell, type Cell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  refereeIntent,
  refereeMove,
  refereeSelfAction,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  verifyEntryCarrier,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import { unwrap, type RequestActivate, type RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "ms_lotus_projector";
const ACTION_ID = `${ENTITY_ID}:0`;
const DRONE = "A:lotus_projector:0";
const entry = loadEntry(ENTITY_ID);
const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: entry };
const RIFLE: WeaponProfile = { id: "w_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 20 }] };
const invisible = [{ name: "Invisible", expiry: { kind: "until_removed" as const } }];

function carrier(systems = [{ id: ENTITY_ID, instanceId: "system:0", name: "Lotus Projector" }]): Combatant {
  const c = combatant("A", { equippedSystems: systems, weapons: [RIFLE], pos: squareCell(2, 2) });
  return { ...c, base: { ...c.base, sensors: 5 } };
}

function fire(state: EncounterState, args: { sites?: Cell[]; choices?: Record<string, string> }) {
  const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, ...args };
  const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects: { overlay } });
  if (r.kind !== "resolved") throw new Error(`expected a resolution, got ${r.kind}`);
  return { ...r, state: unwrap(applyEncounter(state, r.command)).state };
}

/** A deploys the projector at (2,7): its Burst 2 covers x 0..4 on row 7. */
const field = (...others: Combatant[]) => fire(arena(carrier(), ...others), { sites: [squareCell(2, 7)] }).state;

/** `attacker` rifles `target` with the coin scripted to its miss face (1), then a d20 of 12. */
function shoot(state: EncounterState, attacker: string, target: string) {
  const intent: RequestAttack = { type: "request_attack", attacker, target: { kind: "unit", id: target }, weapon: "w_rifle", accuracy: 0 };
  return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([1, 12, 4])), actorId: "authority", effects: { overlay } }));
}
const coined = (r: ReturnType<typeof shoot>) => r.steps.some((s) => s.op === "miss_chance");

describe("ms_lotus_projector — the deploy row and the scout field (ll1-drones 3.4)", () => {
  test("reachability: the carrier holds the system in equippedSystems", () => {
    expect(verifyEntryCarrier({ state: arena(carrier()), combatantId: "A", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "system" });
  });

  test("deploy within Sensors and line of sight: the RAW drone, Invisible, with the Burst 2 field", () => {
    const drone = field().combatants[DRONE]!;
    expect(drone).toMatchObject({ kind: "drone", pos: squareCell(2, 7), current: { hp: 5 }, auraProfile: { radius: 2, facets: ["deny_hide", "deny_invisible"] } });
    expect(drone.base).toMatchObject({ size: 0.5, maxHp: 5, evasion: 10, edef: 10, allegiance: "pc" });
    expect(hasStatus(drone.statuses, "Invisible")).toBe(true);
  });

  test("an attack on the Invisible drone itself still flips the coin", () => {
    expect(coined(shoot(field(combatant("E", { allegiance: "npc", weapons: [RIFLE], pos: squareCell(2, 12) })), "E", DRONE))).toBe(true);
  });

  test("an Invisible hostile in the field is attacked with no coin; outside it, the coin flips", () => {
    const inside = shoot(field(combatant("H", { allegiance: "npc", statuses: invisible, pos: squareCell(3, 7) })), "A", "H");
    expect(coined(inside)).toBe(false);
    expect(inside.steps.some((s) => s.op === "to_hit")).toBe(true);
    expect(coined(shoot(field(combatant("H", { allegiance: "npc", statuses: invisible, pos: squareCell(6, 7) })), "A", "H"))).toBe(true);
  });

  test("a hostile can't Hide in the field, even Invisible; outside it, it can", () => {
    const hide = (state: EncounterState) => refereeSelfAction(state, { type: "request_hide", actor: "H" }, { actorId: "authority" });
    expect(hide(field(combatant("H", { allegiance: "npc", statuses: invisible, pos: squareCell(3, 7) }))).rejection?.message).toContain("field");
    const outside = hide(field(combatant("H", { allegiance: "npc", statuses: invisible, pos: squareCell(6, 7) })));
    expect(outside.rejection).toBeUndefined();
    expect(hasStatus(outside.finalState.combatants.H!.statuses, "Hidden")).toBe(true);
  });

  test("wrong carrier: an allied Invisible character in the field keeps its coin and can Hide", () => {
    const state = field(combatant("B", { statuses: invisible, pos: squareCell(3, 7) }), combatant("E", { allegiance: "npc", weapons: [RIFLE], pos: squareCell(3, 12) }));
    expect(coined(shoot(state, "E", "B"))).toBe(true);
    expect(refereeSelfAction(state, { type: "request_hide", actor: "B" }, { actorId: "authority" }).rejection).toBeUndefined();
  });

  test("wrong carrier: once the drone is recalled, the hostile's coin is back", () => {
    const state = field(combatant("H", { allegiance: "npc", statuses: invisible, pos: squareCell(3, 7) }));
    expect(coined(shoot(fire(state, { choices: { [ENTITY_ID]: "recall" } }).state, "A", "H"))).toBe(true);
  });

  test("wrong carrier: a mech without the system is refused by the carrier check", () => {
    expect(verifyEntryCarrier({ state: arena(carrier([])), combatantId: "A", entryId: ENTITY_ID }).ok).toBe(false);
  });
});

describe("ms_lotus_projector — the reveal and the turn-end Hidden strip (ll1-drones 4.4)", () => {
  const ctx = { actorId: "gm", dice: scriptedDiceSource([]), overlay };
  const run = (state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState => {
    const plan = refereeCommand(state, command, ctx);
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  };
  /** A deploys the projector at (2,7) through the referee, so the landing field acts; then A's turn passes. */
  function deployed(...others: Combatant[]): EncounterState {
    let s = run(arena(carrier(), ...others), { type: "activate_unit", actorId: "gm", combatantId: "A" });
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: ACTION_ID, sites: [squareCell(2, 7)] };
    const plan = refereeIntent(s, intent, { ...ctx, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    s = plan.finalState;
    expect(s.combatants[DRONE]?.pos).toEqual(squareCell(2, 7));
    return run(s, { type: "end_turn", actorId: "gm", combatantId: "A" });
  }
  const disclosure = (state: EncounterState, id: string) => state.combatants[id]!.disclosure;
  const hidden = (state: EncounterState, id: string) => hasStatus(state.combatants[id]!.statuses, "Hidden");
  const hiddenInvisible = [{ name: "Hidden", expiry: { kind: "until_removed" as const } }, ...invisible];
  const withStatuses = (c: Combatant, statuses: Combatant["statuses"]): Combatant => ({ ...c, statuses });

  test("the field lands on a hostile: its stat block is revealed; an ally's disclosure is untouched", () => {
    const s = deployed(combatant("H", { allegiance: "npc", pos: squareCell(3, 7) }), combatant("B", { pos: squareCell(1, 7) }));
    expect(disclosure(s, "H")).toBe("full");
    expect(disclosure(s, "B")).toBeUndefined();
  });

  test("a hostile outside the field stays masked until it walks in", () => {
    let s = deployed(combatant("H", { allegiance: "npc", speed: 20, pos: squareCell(9, 7) }));
    expect(disclosure(s, "H")).toBeUndefined();
    s = run(s, { type: "activate_unit", actorId: "gm", combatantId: "H" });
    expect(disclosure(s, "H")).toBeUndefined();
    const plan = refereeMove(s, { type: "request_move", combatantId: "H", to: squareCell(4, 7) }, { ...ctx, checkpointConsumers: [] });
    expect(plan.rejection).toBeUndefined();
    expect(disclosure(plan.finalState, "H")).toBe("full");
  });

  test("a hostile starting its turn in the field is revealed (a field the deploy did not land on: placed by the bare resolver)", () => {
    let s = field(combatant("H", { allegiance: "npc", pos: squareCell(3, 7) }));
    expect(disclosure(s, "H")).toBeUndefined();
    s = run(run(run(s, { type: "activate_unit", actorId: "gm", combatantId: "A" }), { type: "end_turn", actorId: "gm", combatantId: "A" }), { type: "activate_unit", actorId: "gm", combatantId: "H" });
    expect(disclosure(s, "H")).toBe("full");
  });

  test("a Hidden hostile ending its turn in the field ceases to be Hidden; one ending outside keeps it", () => {
    // Invisible, so the turn-end exposed check (`revealExposedAtTurnEndSteps`) keeps Hidden on its own: only the field strips it.
    const inside = deployed(withStatuses(combatant("H", { allegiance: "npc", pos: squareCell(3, 7) }), hiddenInvisible));
    const ended = run(run(inside, { type: "activate_unit", actorId: "gm", combatantId: "H" }), { type: "end_turn", actorId: "gm", combatantId: "H" });
    expect(hidden(ended, "H")).toBe(false);
    const outside = deployed(withStatuses(combatant("H", { allegiance: "npc", pos: squareCell(9, 7) }), hiddenInvisible));
    const endedOut = run(run(outside, { type: "activate_unit", actorId: "gm", combatantId: "H" }), { type: "end_turn", actorId: "gm", combatantId: "H" });
    expect(hidden(endedOut, "H")).toBe(true);
  });

  test("wrong carrier: a Hidden ally ending its turn in the field keeps Hidden", () => {
    const s = deployed(withStatuses(combatant("B", { pos: squareCell(3, 7) }), hiddenInvisible), combatant("E", { allegiance: "npc", pos: squareCell(14, 14) }));
    const npcPassed = run(run(s, { type: "activate_unit", actorId: "gm", combatantId: "E" }), { type: "end_turn", actorId: "gm", combatantId: "E" });
    const ended = run(run(npcPassed, { type: "activate_unit", actorId: "gm", combatantId: "B" }), { type: "end_turn", actorId: "gm", combatantId: "B" });
    expect(hidden(ended, "B")).toBe(true);
  });
});
