/**
 * The invade-option rail (`ll1-invade-options` 2.1): an `invade_option` clause on a carrier's pilot
 * effect or system adds a row to INVADE's post-hit menu (`act_invade`'s `choose`, `extend:
 * "invade_options"`), after Fragment Signal, as `<entityId>#<key>`. Synthetic entries on the two
 * real carrier vectors: a talent id in `base.pilotEffectIds` and a system in `base.equippedSystems`.
 * 2.2: `refereeIntent` refuses a pre-answered option the attacker may not take, before the dice.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, destroyedItemResourceKey, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource } from "./resolve";
import { isResolutionBroadcastRider, refereeIntent, type GenericResolutionIntent } from "./referee/refereeIntent";
import { SEED_OVERLAY, gatherInvadeOptions, parseOverlayEntry, type LoadedOverlay, type OverlayEntry } from "./effects";

const TALENT: OverlayEntry = {
  id: "t_test_invader:1",
  effects: [
    {
      kind: "invade_option",
      key: "jam",
      label: "Jam",
      effect: [{ op: "add_status", status: "Jammed", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    },
    {
      kind: "invade_option",
      key: "trip",
      label: "Trip — only a Slowed target",
      when: { op: "has_status", who: "target", status: "Slowed" },
      effect: [{ op: "add_status", status: "Immobilized", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    },
  ],
};

const SYSTEM: OverlayEntry = {
  id: "ms_test_spike",
  effects: [
    {
      kind: "invade_option",
      key: "spike",
      label: "Spike",
      effect: [{ op: "add_status", status: "Shredded", until: { kind: "turn", edge: "end", who: "target" }, target: "target" }],
    },
  ],
};

const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [TALENT.id]: TALENT, [SYSTEM.id]: SYSTEM };

function mech(id: string, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 5, speed: 4, size: 1, saveTarget: 11, attackBonus: 0, maxStructure: 4, maxStress: 4, sensors: 10, weapons: [], allegiance: "pc", ...over },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: [],
  };
}

const CARRIER = { pilotEffectIds: [TALENT.id], equippedSystems: [{ id: SYSTEM.id, instanceId: "system:0", name: "Test Spike" }] };

/** A and B on opposite sides, three spaces apart, in Sensors and line of sight. */
function arena(a: Combatant, b: Combatant = mech("B", { allegiance: "npc" })): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of [a, b]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  s = unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: a.id, to: squareCell(0, 0) })).state;
  return unwrap(applyEncounter(s, { type: "place_token", actorId: "gm", combatantId: b.id, to: squareCell(3, 0) })).state;
}

const INVADE = (choices?: Record<string, string>): RequestAttack => ({
  type: "request_attack",
  attacker: "A",
  target: { kind: "unit", id: "B" },
  accuracy: 0,
  tech: true,
  weapon: "act_invade",
  ...(choices ? { choices } : {}),
});

/** A hit (d20 10 vs E-Defense 5), interactive so an unanswered menu halts as a prompt. */
function invade(state: EncounterState, choices?: Record<string, string>) {
  return resolve({ state, intent: INVADE(choices), input: diceInputSource(scriptedDiceSource([10])), actorId: "A", effects: { interactive: true, overlay: OVERLAY } });
}

function menu(state: EncounterState): string[] {
  const r = invade(state);
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  expect(r.promptId).toBe("invade_option");
  return r.options.map((o) => o.id);
}

describe("invade options", () => {
  test("the schema accepts an `invade_option` clause", () => {
    expect(parseOverlayEntry(TALENT).success).toBe(true);
    expect(parseOverlayEntry(SYSTEM).success).toBe(true);
  });

  test("a talent's and a system's options append after Fragment Signal, in carrier order", () => {
    expect(menu(arena(mech("A", CARRIER)))).toEqual(["fragment_signal", "t_test_invader:1#jam", "ms_test_spike#spike"]);
  });

  test("an option whose `when` fails against the target is dropped; it returns once the target qualifies", () => {
    const slowed = mech("B", { allegiance: "npc" });
    slowed.statuses = [{ name: "Slowed", expiry: { kind: "until_removed" } }];
    expect(menu(arena(mech("A", CARRIER)))).not.toContain("t_test_invader:1#trip");
    expect(menu(arena(mech("A", CARRIER), slowed))).toContain("t_test_invader:1#trip");
  });

  test("a carrier without the entries sees Fragment Signal only", () => {
    expect(menu(arena(mech("A")))).toEqual(["fragment_signal"]);
  });

  test("a destroyed system's option goes dark", () => {
    const a = mech("A", CARRIER);
    a.current.resources = { [destroyedItemResourceKey("system:0")]: 1 };
    const state = arena(a);
    expect(gatherInvadeOptions(state, "A", OVERLAY).map((o) => o.id)).toEqual(["t_test_invader:1#jam", "t_test_invader:1#trip"]);
  });

  test("a picked option runs its effect on the target, and the 2 Heat lands once", () => {
    const r = invade(arena(mech("A", CARRIER)), { invade_option: "ms_test_spike#spike" });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const adds = r.steps.filter((s) => s.op === "status_add").map((s) => (s as { status: string; target: string }));
    expect(adds).toEqual([expect.objectContaining({ status: "Shredded", target: "B" })]);
    const heat = r.steps.filter((s) => s.op === "heat_delta");
    expect(heat).toHaveLength(1);
    expect(heat[0]).toMatchObject({ target: "B", delta: 2 });
  });

  test("the recorded answer replays to the same steps", () => {
    const state = arena(mech("A", CARRIER));
    const first = invade(state, { invade_option: "t_test_invader:1#jam" });
    const second = invade(state, { invade_option: "t_test_invader:1#jam" });
    if (first.kind !== "resolved" || second.kind !== "resolved") throw new Error("expected resolved");
    expect(second.steps).toEqual(first.steps);
    expect(first.steps.some((s) => s.op === "status_add" && s.status === "Jammed")).toBe(true);
  });
});

describe("a pre-answered invade option is refereed before the dice", () => {
  /** An empty script: any draw throws, so a rejection here drew no dice. */
  const referee = (state: EncounterState, intent: GenericResolutionIntent, dice: number[] = []) =>
    refereeIntent(state, intent, { actorId: "A", dice: scriptedDiceSource(dice), overlay: OVERLAY, checkpointConsumers: [] });
  const fullTech = (choices: Record<string, string>): GenericResolutionIntent => ({ type: "request_full_tech", actor: "A", option: "invade", target: "B", choices });

  test("an option the attacker doesn't carry is rejected with no dice drawn", () => {
    const plan = referee(arena(mech("A")), INVADE({ invade_option: "ms_test_spike#spike" }));
    expect(plan.rejection?.message).toContain('has no invade option "ms_test_spike#spike"');
    expect(plan.entries).toHaveLength(0);
  });

  test("an option whose `when` fails against the target is rejected with no dice drawn", () => {
    const plan = referee(arena(mech("A", CARRIER)), INVADE({ invade_option: "t_test_invader:1#trip" }));
    expect(plan.rejection?.message).toContain("can't take");
  });

  test("a Full Tech Invade pick is refereed the same way", () => {
    expect(referee(arena(mech("A")), fullTech({ invade_option: "ms_test_spike#spike" })).rejection?.message).toContain("full tech: invade:");
  });

  test("a carried option, Fragment Signal, and a bare Invade all pass to the dice", () => {
    expect(referee(arena(mech("A", CARRIER)), INVADE({ invade_option: "ms_test_spike#spike" }), [10]).rejection).toBeUndefined();
    expect(referee(arena(mech("A")), INVADE({ invade_option: "fragment_signal" }), [10]).rejection).toBeUndefined();
    expect(referee(arena(mech("A")), INVADE(), [10]).rejection).toBeUndefined();
  });

  test("a contributed option's label names it on the resolution record", () => {
    const plan = referee(arena(mech("A", CARRIER)), INVADE({ invade_option: "ms_test_spike#spike" }), [10]);
    const rider = plan.entries[0]?.broadcastRider;
    if (!isResolutionBroadcastRider(rider)) throw new Error("expected a resolution rider");
    expect(rider.resolution.about?.techOption).toEqual({ id: "ms_test_spike#spike", name: "Spike", action: "Invade" });
  });
});
