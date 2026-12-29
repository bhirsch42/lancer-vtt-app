/**
 * **GM-adjudicated damage at the ROOM boundary** — the three things `cli/proofs/gm-damage.test.ts`
 * structurally cannot prove, because a CLI proof drives a single GM socket against a real
 * server and sees only the resulting state.
 *
 *   1. **The GM-only wall.** The proof runs as the GM, so it can never show a *player* being
 *      denied. That gate is the whole of D4 and needs a room with a `roleOf` and two slots.
 *   2. **The prompt round-trip as a MESSAGE.** The proof asserts the CLI's `--json` payload;
 *      this asserts the room actually emits an `encounter_prompt` and applies nothing, which is
 *      what a browser client will read.
 *   3. **Every observer sees it.** Shared board, so the bystander socket's broadcast is the
 *      assertion, not the sender's.
 *
 * The damage arithmetic itself (armor / AP / burn / heat / overshield / destruction) is proved in
 * the script against a real server and real content, and is deliberately **not** restated here —
 * duplicating it against hand-built fixtures would add a second thing to keep in sync without
 * adding a second piece of evidence.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, hasStatus, squareCell, type Combatant, type PilotData } from "@lancer-vtt/domain";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { spawnMech } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

/**
 * A pilot whose Everest carries **one equipped Main weapon** — spawned through the REAL adapter.
 *
 * The mount is load-bearing and the fixture is real for the same reason: a System Trauma row needs
 * at least one *valid* pick or it escalates past the prompt entirely (Core p.80), so a mech with
 * no destroyable weapon would make the prompt test pass for the wrong reason — proving "no prompt"
 * rather than "prompt correctly routed". A hand-built `base.mounts` was tried first and did exactly
 * that: it produced no valid pick, the row escalated, the hit applied, and the test failed loudly
 * rather than silently, which is the only reason this note exists instead of a hollow green.
 */
const PILOT: PilotData = {
  id: "p1", callsign: "Anvil", name: "R. Kade", level: 2,
  mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
  skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
  mechs: [{
    id: "m1", name: "Bulwark", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
  }],
  owner: "alice",
};

/** The spawned mech, re-stamped with `slot` as its controller. */
function mech(id: string, slot: string | null): Combatant {
  const spawned = unwrap(spawnMech({ combatantId: id, pilotData: PILOT, mechIdx: 0, compendium: loadCoreCompendium() }));
  return { ...spawned, controllerSlotId: slot };
}

/** A gated room: GM, plus alice who controls `amech`. */
function setup(id: string, dice?: number[]) {
  const room = new EncounterRoom({
    encounterId: id,
    initial: emptyEncounter(id, id, "2d-square"),
    roleOf,
    ...(dice ? { dice: { roll: () => dice.shift() ?? 1 } } : {}),
  });
  const gm = new FakeSocket();
  const alice = new FakeSocket();
  const gmid = room.join(gm, "gm");
  const aliceId = room.join(alice, "alice");
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmid, combatant: mech("amech", "alice") } });
  room.handle(gmid, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: gmid, combatantId: "amech", to: squareCell(1, 0) } });
  return { room, gm, alice, gmid, aliceId };
}

describe("GM-adjudicated damage — the room boundary", () => {
  test("a PLAYER cannot adjudicate damage, not even against the unit it controls", () => {
    // The load-bearing half of D4: alice OWNS `amech`, so a gate keyed on the touched combatant
    // would let this through. The gate keys on the initiating source, and GM damage has none —
    // which is exactly why it must be GM-tier rather than owner-tier.
    const { room, aliceId } = setup("gmd-deny");
    const before = room.state.combatants["amech"]!.current.hp;

    room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "amech", amount: 5, damageType: "kinetic" } });

    expect(room.state.combatants["amech"]!.current.hp).toBe(before);
  });

  test("the GM can adjudicate damage against that same unit, and every observer sees it", () => {
    const { room, gm, alice, gmid } = setup("gmd-allow");

    // Read the spawned max off state rather than hardcoding it: the fixture is a REAL Everest, so
    // its HP is whatever the frame + this pilot's HULL grant, and a literal here would be a second
    // thing to keep in sync with the compendium.
    const full = room.state.combatants["amech"]!.current.hp;
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "amech", amount: 4, damageType: "kinetic" } });

    const expected = full - 4; // the fixture's armor is 0, so the whole 4 lands.
    expect(room.state.combatants["amech"]!.current.hp).toBe(expected);
    // The bystander's OWN broadcast carries it — a shared board, not just the sender's view.
    for (const s of [gm, alice]) {
      const seen = s.last("encounter_change")!.state as ReturnType<typeof emptyEncounter>;
      expect(seen.combatants["amech"]!.current.hp).toBe(expected);
    }
  });

  test("a lethal hit on a multi-Structure mech PROMPTS instead of auto-picking, and applies nothing", () => {
    // d6=3 → System Trauma; d6=1 → the mount category. Both draws are consumed before the throw.
    const { room, gmid, alice } = setup("gmd-prompt", [3, 1]);
    const promptsBefore = alice.count("encounter_prompt");
    const full = room.state.combatants["amech"]!.current.hp;

    // Exactly lethal: enough to reach 0 HP and raise the Structure check, no more.
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "amech", amount: full, damageType: "kinetic" } });

    // Nothing applied — this is the half that makes the prompt meaningful rather than decorative.
    expect(room.state.combatants["amech"]!.current.hp).toBe(full);
    expect(room.state.combatants["amech"]!.current.structure).toBe(room.state.combatants["amech"]!.base.maxStructure);
    expect(hasStatus(room.state.combatants["amech"]!.statuses, "Destroyed")).toBe(false);

    // And a real prompt reached the TARGET's owner — alice, not just the GM who sent it. That
    // routing is the point of D3: the choice of which of alice's mounts explodes is hers.
    expect(alice.count("encounter_prompt")).toBe(promptsBefore + 1);
    const prompt = alice.last("encounter_prompt")!.prompt;
    expect(prompt.promptId).toContain("system_trauma");
    expect(prompt.options.length).toBeGreaterThan(0);
    // It is ALICE's mount being chosen, so the prompt names her unit as the decider.
    expect(prompt.who).toBe("amech");
  });

  test("the answered re-submit applies the hit — structure spent, the chosen mount destroyed", () => {
    const { room, gmid, alice } = setup("gmd-answer", [3, 1, 3, 1]);
    const full = room.state.combatants["amech"]!.current.hp;
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "amech", amount: full, damageType: "kinetic" } });
    const prompt = alice.last("encounter_prompt")!.prompt;
    const chosen = prompt.options[0]!.id;

    room.handle(gmid, {
      type: "encounter_intent",
      intent: { type: "request_gm_damage", target: "amech", amount: full, damageType: "kinetic", choices: { [prompt.promptId]: chosen } },
    });

    const after = room.state.combatants["amech"]!;
    expect(after.current.structure).toBe(3); // one point marked by the 0-HP drop
    // The System Trauma row really destroyed something — a `destroyed:<key>` resource marker.
    expect(Object.keys(after.current.resources ?? {}).some((k) => k.startsWith("destroyed:"))).toBe(true);
  });

  test("a malformed amount is rejected as a no-op, never clamped into something plausible", () => {
    const { room, gmid } = setup("gmd-reject");
    const before = room.state.combatants["amech"]!.current.hp;

    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "amech", amount: -5, damageType: "kinetic" } });
    room.handle(gmid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "nobody", amount: 5, damageType: "kinetic" } });

    expect(room.state.combatants["amech"]!.current.hp).toBe(before);
  });
});
