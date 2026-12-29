/**
 * Reveal on use through the real encounter room (`decisions/0207`, `npc-feature-reveal-on-use`
 * Phase 4). A class-tier Assault firing its rifle writes the rifle into its own
 * `revealedFeatureIds` BEFORE the resolution broadcasts, so the card that reveals it already names
 * it; a player's projection of that unit then carries the rifle row with one weapon still locked;
 * undoing the shot un-reveals; a second Assault that never fired stays locked (per unit, D1).
 *
 * Reaction spends (Hunker Down) need the shipped sidecar's reaction handlers, so the real-content
 * leg lives in `cli/proofs/npc-feature-reveal.test.ts`; the spend-to-feature mapping itself is
 * unit-tested in `packages/domain/src/encounter/featureReveal.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { projectCombatantFor, type Combatant } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type SystemFeedEntry } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { RoomSocket } from "./commandRoom";

const RIFLE = "npcf_heavy_assault_rifle_assault";
const KNIFE = "npcf_combat_knife_assault";

const slot = (id: string, name: string, role: "gm" | "player") => ({ id, name, role, viewState: { currentScreen: null, activeBanner: null } });

function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Reveal Test",
        passwordHash: null,
        tableScene: { kind: "narrative" },
        savedRulings: {},
        backdrop: null,
        slots: { gm: slot("gm", "GM", "gm"), nomad: slot("nomad", "NOMAD", "player") },
      },
      tokens: {},
    },
  });
}

class CaptureSocket implements RoomSocket {
  readonly messages: EncounterServerMessage[] = [];
  send(data: string): void {
    this.messages.push(decode<EncounterServerMessage>(data));
  }
}

type ChangeFrame = Extract<EncounterServerMessage, { type: "encounter_change" }>;

function resolutionFrames(messages: EncounterServerMessage[]): ChangeFrame[] {
  return messages.filter((m): m is ChangeFrame => m.type === "encounter_change" && m.resolution !== undefined);
}

function weapon(id: string, name: string) {
  return { id, name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range" as const, val: 10 }] };
}

function assault(id: string, x: number): Combatant {
  return {
    id,
    kind: "npc",
    name: `Assault ${id}`,
    pos: { grid: "square", x, y: 0 },
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc",
      weapons: [weapon(RIFLE, "Heavy Assault Rifle"), weapon(KNIFE, "Combat Knife")],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function target(): Combatant {
  return {
    id: "pc",
    kind: "mech",
    name: "Target",
    pos: { grid: "square", x: 3, y: 0 },
    base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 15, heat: 0 },
    statuses: [],
    controllerSlotId: "nomad",
  };
}

describe("reveal on use, through the encounter room (decisions/0207)", () => {
  test("a class-tier Assault's shot reveals its rifle before the card goes out; the player sees the row; undo un-reveals; its sibling stays locked", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-reveal");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [assault("a1", 0), assault("a2", 1), target()]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    const before = structuredClone(room.state);

    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "a1", target: { kind: "unit", id: "pc" }, weapon: RIFLE, accuracy: 0 } }),
    );

    // Server state: the shooter's set holds the rifle; its sibling's is untouched (D1).
    expect(room.state.combatants.a1!.revealedFeatureIds).toEqual([RIFLE]);
    expect(room.state.combatants.a2!.revealedFeatureIds).toBeUndefined();

    // The revealing card already names the rifle, on the wire and in the durable feed.
    const [frame] = resolutionFrames(socket.messages);
    expect(frame!.resolution!.about?.weapon).toMatchObject({ name: "Heavy Assault Rifle", id: RIFLE });
    const damage = (frame!.resolution!.steps as { op: string }[]).find((s) => s.op === "damage");
    expect(damage).toMatchObject({ source: { kind: "weapon", name: "Heavy Assault Rifle", id: RIFLE } });
    await world.game.feedSettled();
    const feedRes = world.game.feedSnapshot().find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about?.weapon).toMatchObject({ name: "Heavy Assault Rifle" });

    // A player's render-time projection: the rifle row, one weapon still locked; the sibling bare.
    const asPlayer = (id: string) => projectCombatantFor({ combatant: room.state.combatants[id]!, viewerSlot: "nomad", role: "player", state: room.state });
    const shooter = asPlayer("a1");
    expect(shooter.base.weapons?.map((w) => w.name)).toEqual(["Heavy Assault Rifle"]);
    expect(shooter).toMatchObject({ disclosure: "class", redactedCounts: { weapons: 1, features: 0 } });
    expect(asPlayer("a2").base).toEqual({ size: 1, allegiance: "npc" });

    // One undo takes back the shot AND the reveal: the same undo unit.
    await Promise.resolve(room.handle(aid, { type: "encounter_undo" }));
    // (Not whole-combatant equality: undo leaves the attack ordinal at 0 rather than absent, a
    // pre-existing residue of the resource_delta inverse that has nothing to do with the reveal.)
    expect(room.state.combatants.a1!.base).toEqual(before.combatants.a1!.base);
    expect("revealedFeatureIds" in room.state.combatants.a1!).toBe(false);
    expect(room.state.combatants.pc!.current.hp).toBe(15);
  });

  test("the reveal rides the shot's own log entry; a second shot with the same weapon adds none; a different weapon appends", async () => {
    const world = await WorldRooms.boot(freshStore(), { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4, 15, 4, 15, 4]) });
    const room = world.resolveEncounter("enc-reveal-twice");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [{ ...assault("a1", 2) }, target()]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    const fire = (w: string) =>
      Promise.resolve(room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "a1", target: { kind: "unit", id: "pc" }, weapon: w, accuracy: 0 } }));
    await fire(RIFLE);
    const revealsLogged = () => room.retainedLog().flatMap((e) => e.steps ?? []).filter((st) => st.op === "features_revealed").length;
    expect(revealsLogged()).toBe(1);
    await fire(RIFLE);
    // The second shot's resolution carries no `features_revealed` step: nothing new was named.
    expect(revealsLogged()).toBe(1);
    await fire(KNIFE);
    expect(room.state.combatants.a1!.revealedFeatureIds).toEqual([RIFLE, KNIFE]);
  });
});
