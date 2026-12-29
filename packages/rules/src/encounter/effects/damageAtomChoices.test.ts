/**
 * The `damage` atom's cascade must read the recorded answers, not only `interactive`
 * (`event-engine-baseline` 1.4). A `damage` atom that takes a mech's structure can roll System
 * Trauma, whose "of your choice" pick halts an interactive resolution (Core p.80). The answered
 * re-run carries the pick on `ctx.choices`; before this fix the cascade got `interactive` alone, so
 * it raised the same prompt again and the table could never get past it.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../../dice";
import { systemTraumaPromptId } from "../tables";
import { promptingChoices } from "./choices";
import { interpretEffect, NeedsDecisionSignal } from "./interpret";

const weapon = (id: string, instanceId: string): WeaponProfile => ({ id, instanceId, name: id, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0 });

/** A two-mount mech at 2 HP, so 6 damage takes one structure (4 → 3) and rolls the Structure table. */
const M: Combatant = {
  id: "M",
  kind: "mech",
  name: "M",
  base: {
    maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, maxStructure: 4, maxStress: 4, destructionOutcome: "wreck", allegiance: "pc",
    weapons: [weapon("wa", "0:0"), weapon("wb", "1:0")],
    mounts: [{ type: "Aux", slots: [{ weaponInstanceId: "0:0" }] }, { type: "Aux", slots: [{ weaponInstanceId: "1:0" }] }],
  },
  current: { hp: 2, heat: 0, structure: 4, stress: 4 },
  statuses: [],
};
const A: Combatant = { ...M, id: "A", name: "A", current: { hp: 20, heat: 0, structure: 4, stress: 4 } };

function arena() {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [A, M]) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/** Structure table d6 = 3 (System Trauma), then its category d6 = 2 (weapons: a mount). */
const TRAUMA_TO_MOUNT = [3, 2];
const PROMPT = systemTraumaPromptId("M", 3);

function hit(answers?: Record<string, string>) {
  return interpretEffect([{ op: "damage", amount: 6, dtype: "kinetic", target: "target" }], {
    state: arena(),
    actors: { self: "A", target: "M", attacker: "A" },
    dice: scriptedDiceSource(TRAUMA_TO_MOUNT),
    interactive: true,
    choices: promptingChoices(answers),
  });
}

describe("the `damage` atom's System Trauma pick round-trips", () => {
  test("unanswered: the pick halts, asked of the damaged mech", () => {
    expect(() => hit()).toThrow(NeedsDecisionSignal);
  });

  test("answered: the re-run destroys the chosen mount instead of asking again", () => {
    const r = hit({ [PROMPT]: "mount:1" });
    expect(r.steps.filter((s) => s.op === "destroy_item")).toEqual([{ op: "destroy_item", target: "M", key: "1:0", destroyed: true }]);
  });
});
