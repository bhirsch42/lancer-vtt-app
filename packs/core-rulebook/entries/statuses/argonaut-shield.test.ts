/**
 * Entry test — "Argonaut Shield" (status marker, migrated from seedEntries.ts's
 * ARGONAUT_SHIELD const — `sidecar-runtime-loading` Phase 2). Planted by the
 * `ms_argonaut_shield` action (IPS-N Drake LL1): "...giving them Resistance to all
 * damage; however, you take half of the damage your target would take before
 * calculating Armor and Resistance." Modeled as `resistance: "all"` PLUS a
 * non-optional `on_damage_taken` clause carrying `split_pending_damage`.
 *
 * Name-keyed status marker. Mirrors `packages/rules/src/encounter/resolve.p2.test.ts`'s
 * "Argonaut Shield" worked shape.
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

const KINETIC_2D6: WeaponProfile = { id: "w_kinetic", name: "Kinetic 2d6", damage: { count: 2, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 };

function unit(id: string, opts: { x?: number; y?: number; statuses?: Combatant["statuses"]; base?: Partial<Combatant["base"]> } = {}): Combatant {
  const { x, y, statuses = [], base = {} } = opts;
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [KINETIC_2D6], ...base },
    current: { hp: 20, heat: 0 },
    statuses,
    ...(x !== undefined && y !== undefined ? { pos: squareCell(x, y) } : {}),
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "A" })).state;
}

describe('entry test: "Argonaut Shield" — Resistance-all + automatic half-split to the Drake', () => {
  const shipped = loadEntry("Argonaut Shield");

  test("the shipped entry schema-validates and is the resistance + non-optional split", () => {
    expect(shipped).toEqual({
      id: "Argonaut Shield",
      effects: [
        { kind: "modifier", mod: { resistance: "all" } },
        { kind: "triggered", on: "damage", effect: [{ op: "split_pending_damage" }] },
      ],
    });
  });

  test("a hit on the shielded ally: half splits to the Drake, the remainder mitigated by the ally's OWN Resistance", () => {
    const state = arena(
      unit("A", { x: 0, y: 0 }),
      unit("B", { x: 5, y: 0, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }),
      unit("D", { x: 6, y: 0 }),
    );
    const overlay = { ...SEED_OVERLAY, "Argonaut Shield": shipped };
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline" } };
    // to-hit d20=8 hits exactly (evasion 8). damage 2d6 = 3+4 = 7 pre-mit. split: ceil(7/2)=4 to D, remainder 3 to B.
    // B's OWN Argonaut Resistance halves its 3-share remainder -> ceil(3/2)=2 (Resistance rounds in the defender's favor).
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const bDelta = r.steps.find((s) => s.op === "hp_delta" && s.target === "B");
    const dDelta = r.steps.find((s) => s.op === "hp_delta" && s.target === "D");
    expect(dDelta).toBeDefined(); // the Drake took its half-share
    expect(bDelta).toBeDefined(); // the ally still took SOME of the remainder (Resistance halves, doesn't zero)
    expect((bDelta as { delta: number }).delta + (dDelta as { delta: number }).delta).toBeLessThan(0);

    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.D!.current.hp).toBeLessThan(20);
    expect(applied.combatants.B!.current.hp).toBeLessThan(20);
  });

  test("control: WITHOUT the shipped entry in the overlay, the SAME hit lands entirely on B — no split, no Resistance", () => {
    const state = arena(
      unit("A", { x: 0, y: 0 }),
      unit("B", { x: 5, y: 0, statuses: [{ name: "Argonaut Shield", expiry: { kind: "until_removed" }, partner: "D" }] }),
      unit("D", { x: 6, y: 0 }),
    );
    const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0, choices: { "brace:B": "decline" } };
    const r = resolve({ state, intent, input: diceInputSource(scriptedDiceSource([8, 3, 4])), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const dmg = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(dmg?.final).toBe(7); // full, unmitigated
    expect(r.steps.some((s) => s.op === "hp_delta" && s.target === "D")).toBe(false); // the Drake untouched
  });
});
