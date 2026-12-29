/**
 * The Tiger-Hunter Combat Sheathe (`mw_xiaoli_combat_sheathe`, `ll1-features` 8.5) through the real
 * room: "This weapon can attack two targets at a time, and can be used even while JAMMED."
 *
 * The Jammed half lives in the room's status-legality gate (`encounterGateLadder.ts`), so it is
 * proved here rather than in the pack's entry test. A Jammed mech attacks with the Sheathe, naming a
 * second adjacent target (`alsoTargets`), and both take its damage. The same mech firing a plain
 * weapon is refused, and so is the Sheathe with its entry out of the overlay.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, type LoadedOverlay } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import sheathe from "../../packs/core-rulebook/entries/weapons/xiaoli-combat-sheathe";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  lastRejection(): string | undefined {
    const r = this.received.filter((m) => m.type === "encounter_command_rejected") as Extract<EncounterServerMessage, { type: "encounter_command_rejected" }>[];
    return r.at(-1)?.reason;
  }
}

const SHEATHE: WeaponProfile = { id: "mw_xiaoli_combat_sheathe", name: "Tiger-Hunter Combat Sheathe", type: "Melee", damage: { count: 1, sides: 3, bonus: 2, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "threat", val: 1 }] };
const SWORD: WeaponProfile = { ...SHEATHE, id: "mw_test_sword", name: "Sword" };

function unit(id: string, at: { x: number; y: number }, extra: Partial<Combatant> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: id === "atk" ? "pc" : "npc", weapons: [SHEATHE, SWORD] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos: { grid: "square", x: at.x, y: at.y },
    ...extra,
  };
}

/** A Jammed attacker at (0,0) between B at (1,0) and C at (0,1); the attack's dice. */
function room(overlay: LoadedOverlay, dice: number[]) {
  const r = new EncounterRoom({ encounterId: "jam", initial: emptyEncounter("jam", "jam"), dice: scriptedDiceSource(dice), overlay });
  const gm = new FakeSocket();
  const id = r.join(gm, "gm");
  const jammed = unit("atk", { x: 0, y: 0 }, { statuses: [{ name: "Jammed", expiry: { kind: "until_removed" } }] });
  for (const c of [jammed, unit("B", { x: 1, y: 0 }), unit("C", { x: 0, y: 1 })]) r.handle(id, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: id, combatant: c } });
  return { r, gm, id };
}
const attack = (weapon: string) => ({ type: "encounter_intent" as const, intent: { type: "request_attack" as const, attacker: "atk", target: { kind: "unit" as const, id: "B" }, alsoTargets: weapon === SHEATHE.id ? ["C"] : undefined, weapon, accuracy: 0 } });
const OVERLAY: LoadedOverlay = { ...SEED_OVERLAY, [SHEATHE.id]: sheathe };

describe("the Tiger-Hunter Combat Sheathe — two targets, usable while Jammed", () => {
  test("a Jammed mech attacks B and C with the Sheathe; both take its damage", () => {
    // The shared pool (d3 1, its crit extension's d3), then a d20 each for B and C.
    const { r, gm, id } = room(OVERLAY, [1, 1, 15, 15]);
    r.handle(id, attack(SHEATHE.id));
    expect(gm.lastRejection()).toBeUndefined();
    expect([r.state.combatants.B!.current.hp, r.state.combatants.C!.current.hp]).toEqual([7, 7]);
  });

  test("a plain weapon, or the Sheathe with its entry out of the overlay, is refused while Jammed", () => {
    const plain = room(OVERLAY, [15, 1]);
    plain.r.handle(plain.id, attack(SWORD.id));
    expect(plain.gm.lastRejection()).toContain("Jammed");
    const bare = room(SEED_OVERLAY, [15, 1]);
    bare.r.handle(bare.id, attack(SHEATHE.id));
    expect(bare.gm.lastRejection()).toContain("Jammed");
    expect(bare.r.state.combatants.B!.current.hp).toBe(10);
  });
});
