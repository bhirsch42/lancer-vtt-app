/**
 * Entry test — `Pause Engine Shield` (status marker, engine-internal — NOT a RAW-named condition;
 * Core p.292, the Bastion's "Pause" Engine System). Planted by `npcf_pause_engine_bastion`'s
 * action clause on the Bastion itself only (see that entry's own entry test for the demand-(c)
 * control proving an adjacent ally never receives it).
 *
 * RAW: "…[rules text omitted]
 *
 * ."
 *
 * Two independent clauses: a `modifier { immunity: [{kind:"damage_and_effects"}] }` (folds
 * through `immuneToDamage`, RAW p.68 — a NO-OP, not a mitigated-to-zero number: the `damage`
 * step is flagged `immune: true` and the `hp_delta` step is suppressed entirely) plus a
 * status-lost trigger that plants Stunned until the carrier's OWN following turn start — the
 * shield's built-in cost. The Stun rides the loss because the shield expires at the Bastion's
 * turn start before turn-start triggers gather, and while it holds its own immunity would block
 * the Stun. The REAL TURN CYCLE arm below drives the production referee to prove it lands.
 *
 * **`damage_and_effects`, not `all`** — the exact RAW shape (Immunity to all damage AND
 * effects, not the control-axis immunity `all` would additionally grant). This entry test checks
 * the shipped entry schema-matches `damage_and_effects` explicitly.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, type EncounterState } from "@lancer-vtt/domain";
import type { Combatant, DamageStep, StatusAddStep, WeaponProfile } from "@lancer-vtt/domain";
import {
  diceInputSource,
  refereeCommand,
  refereeIntent,
  resolve,
  resolveLifecycleTrigger,
  resolveStatusLostHandlers,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type GenericResolutionIntent,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, resolvedOrThrow } from "../_helpers/test-helpers";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Pause Engine Shield";

const KINETIC_WEAPON: WeaponProfile = {
  id: "mw_plain_kinetic",
  name: "Plain Kinetic Weapon",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function damageStepOf(r: Resolved): DamageStep {
  const s = r.steps.find((s): s is DamageStep => s.op === "damage");
  if (!s) throw new Error("no damage step");
  return s;
}

/** Attack B (carrying `targetStatuses`) with A's kinetic weapon — a guaranteed hit (target evasion 0). */
function attack(overlay: Record<string, OverlayEntry>, targetStatuses: Combatant["statuses"], dice: number[]): { r: Resolved; state: ReturnType<typeof arena> } {
  const state = arena(
    combatant("A", { weapons: [KINETIC_WEAPON], attackBonus: 2 }),
    combatant("B", { allegiance: "npc", evasion: 0, statuses: targetStatuses }),
  );
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: KINETIC_WEAPON.id, accuracy: 0 };
  const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } }));
  return { r, state };
}

const SHIELDED: Combatant["statuses"] = [{ name: "Pause Engine Shield", expiry: { kind: "turn", edge: "start", who: "source" }, source: "bast" }];

describe('entry test: Pause Engine Shield — damage-and-effects immunity while carried, plus the turn-start Stun cost', () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped entry schema-validates as a damage_and_effects immunity modifier (with the ally-gap advisory) plus a status-lost Stun grant", () => {
    expect(shipped.id).toBe(ENTITY_ID);
    expect(shipped.effects).toHaveLength(2);
    expect(shipped.effects[0]).toMatchObject({
      kind: "modifier",
      mod: { immunity: [{ kind: "damage_and_effects" }] },
    });
    const advisory = (shipped.effects[0] as { mod: { advisory?: string } }).mod.advisory;
    expect(advisory).toBeDefined();
    expect(advisory).toContain("adjacent allied character");
    expect(shipped.effects[1]).toEqual({
      kind: "triggered",
      on: "status",
      match: { family: "status", change: "lost", reason: "expired" },
      effect: [{ op: "add_status", status: "Stunned", target: "self", until: { kind: "turn", edge: "start", who: "target" } }],
    });
  });

  test("POSITIVE: while carried, a real resolved attack's damage step is flagged immune and NO hp_delta is emitted — HP holds", () => {
    const { r, state } = attack(overlay, SHIELDED, [10, 5]); // d20=10 vs evasion 0 -> hit; fallback 1d6=5.
    const damage = damageStepOf(r);
    expect(damage.immune).toBe(true);
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBe(state.combatants.B!.current.hp);
  });

  test("NEGATIVE CONTROL: the identical attack against the SAME target WITHOUT the shield damages normally — proves 5b isn't vacuous (not a miss, not a budget rejection)", () => {
    const { r, state } = attack(overlay, [], [10, 5]);
    const damage = damageStepOf(r);
    expect(damage.immune).toBeUndefined();
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBeLessThan(state.combatants.B!.current.hp);
  });

  test("control: without the entity in the overlay, the SAME shielded target takes full damage (the immunity is not free-floating engine behavior)", () => {
    const { r, state } = attack(SEED_OVERLAY, SHIELDED, [10, 5]);
    const damage = damageStepOf(r);
    expect(damage.immune).toBeUndefined();
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(true);
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants.B!.current.hp).toBeLessThan(state.combatants.B!.current.hp);
  });

  test("losing the shield Stuns its carrier until the start of the carrier's following turn — the shield's immunity is gone by then, so it can't block the Stun", () => {
    const state = arena(combatant("bast", { allegiance: "npc" })); // post-removal: the shield is already off
    const fired = resolveStatusLostHandlers({ reason: "expired", state, combatantId: "bast", lost: [{ name: ENTITY_ID, source: "bast" }], input: diceInputSource(scriptedDiceSource([])), overlay });
    const adds = fired ? fired.steps.filter((s): s is StatusAddStep => s.op === "status_add") : [];
    expect(adds).toEqual([expect.objectContaining({ target: "bast", status: "Stunned", expiry: { kind: "turn", edge: "start", who: "target" } })]);
  });

  test("control: a carrier with NO Pause Engine Shield starting its turn is not Stunned by this entry", () => {
    const state = arena(combatant("bast", { allegiance: "npc" }));
    const fired = resolveLifecycleTrigger({ state, point: "turn_start", carriers: ["bast"], input: diceInputSource(scriptedDiceSource([])), overlay });
    if (fired) {
      const adds = fired.steps.filter((s): s is StatusAddStep => s.op === "status_add");
      expect(adds.some((s) => s.status === "Stunned")).toBe(false);
    }
  });

  // ── THE REAL TURN CYCLE through the production referee (`driveActivation`'s real hook order) ──

  const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
  const BASTION_FEATURE = "npcf_pause_engine_bastion";
  const cycleOverlay = { ...overlay, [BASTION_FEATURE]: loadEntry(BASTION_FEATURE) };
  const dice = scriptedDiceSource(Array(64).fill(3));

  function drive(state: EncounterState, command: Parameters<typeof refereeCommand>[1]): EncounterState {
    const plan = refereeCommand(state, command, { actorId: "gm", dice, overlay: cycleOverlay });
    if (plan.rejection) throw new Error(`referee rejected ${command.type}: ${plan.rejection.message}`);
    return plan.finalState;
  }

  function startedFight(): EncounterState {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bastion")!;
    const spawned = spawnNpc({ combatantId: "bast", npcClass: cls, tier: 1, compendium: new Compendium([pack]), optionalFeatureIds: [BASTION_FEATURE] });
    if (!spawned.ok) throw new Error(spawned.error);
    let s = emptyEncounter("enc", "Arena");
    for (const c of [spawned.value, combatant("pc1", { allegiance: "pc" })]) {
      s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
    }
    return s;
  }

  const statusNames = (s: EncounterState, id: string) => s.combatants[id]!.statuses.map((x) => x.name);

  test("REAL TURN CYCLE: the Bastion raises the shield; at the start of its next turn the shield is gone and it is STUNNED; the Stun expires at the start of its following turn", () => {
    const pcTurn = (s: EncounterState) =>
      drive(drive(s, { type: "activate_unit", actorId: "gm", combatantId: "pc1" }), { type: "end_turn", actorId: "gm", combatantId: "pc1" });
    let s = pcTurn(startedFight());
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "bast" });
    const intent: RequestActivate = { type: "request_activate", actor: "bast", action: BASTION_FEATURE };
    const plan = refereeIntent(s, intent as GenericResolutionIntent, { actorId: "gm", dice, overlay: cycleOverlay, checkpointConsumers: [] });
    if (plan.rejection) throw new Error(plan.rejection.message);
    s = plan.finalState;
    expect(statusNames(s, "bast")).toContain("Pause Engine Shield");
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "bast" });
    s = pcTurn(drive(s, { type: "end_round", actorId: "gm" }));
    expect(statusNames(s, "bast")).toContain("Pause Engine Shield"); // up until the Bastion's own next turn start

    // THE ARM: the Bastion's next turn start strips the shield and lands the Stun.
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "bast" });
    expect(statusNames(s, "bast")).not.toContain("Pause Engine Shield");
    expect(statusNames(s, "bast")).toContain("Stunned");

    // Stunned holds until the start of its FOLLOWING turn, not the end of this one.
    s = drive(s, { type: "end_turn", actorId: "gm", combatantId: "bast" });
    s = pcTurn(drive(s, { type: "end_round", actorId: "gm" }));
    expect(statusNames(s, "bast")).toContain("Stunned");
    s = drive(s, { type: "activate_unit", actorId: "gm", combatantId: "bast" });
    expect(statusNames(s, "bast")).not.toContain("Stunned");
  });
});
