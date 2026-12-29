/**
 * **Every rider without an attack roll records who acted** (`narration-ledger-retirement` Phase 2).
 * Before this, only the attack/activation builder in `refereeIntent.ts` set `about`, so a Search, a
 * Hide, a mine going off or the GM's damage reached the feed with no actor, and the narrator could
 * not name who did it. Each test drives a real intent through `EncounterRoom` and reads the durable
 * feed's `about`, the record COMMS renders:
 *
 *  - **2.1** `about.actor` + `about.action` (the resolution kind) on each bespoke rider family: self
 *    (Hide), contest (Search), deploy (Deploy Drone/Mine, Detonate Mine), the GM's damage (the
 *    `GM_ACTOR` sentinel), and a generic resolution with no ledger action id (Overcharge).
 *  - **2.2** `about.item` on an activation, off the granted affordance's frozen `name`; and the
 *    class-tier redaction of it on both sinks.
 *  - **2.3** the activation's own `extra_damage` records `{ kind: "rider", name }` as its source.
 *  - The feed's `names` still name a unit the resolution removed (a detonated mine).
 *  - **2.4** `about` is not folded: undo restores the exact pre-state, and redo the exact post-state.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, grantedAffordance, type Combatant, type DisclosureLevel, type ResolutionAbout, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, type LoadedOverlay } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type EncounterFeedBridge, type RoomSocket } from "./encounterRoom";

class CaptureSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

type FeedResolution = { kind?: string; steps: ResolvedStep[]; about?: ResolutionAbout; names?: Record<string, string> };

function recordingFeed(out: FeedResolution[]): EncounterFeedBridge {
  return {
    resolution: (r) => out.push(r as FeedResolution),
    command: () => {},
    decision: () => {},
    decisionResolved: () => {},
    decisionOutcome: () => {},
  };
}

function unit(id: string, x: number, over: Omit<Partial<Combatant>, "base"> & { base?: Partial<Combatant["base"]> } = {}): Combatant {
  const { base, ...rest } = over;
  return {
    id,
    kind: "mech",
    name: id,
    pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc", weapons: [], saveTarget: 10, ...base },
    current: { hp: 20, heat: 0 },
    statuses: [],
    ...rest,
  };
}

/** A granted system whose one action deals a flat 2 explosive to its target (the `extra_damage` rider shape Frag Grenades uses). */
const LAUNCHER_ID = "sys_launcher";
const OVERLAY: LoadedOverlay = {
  [LAUNCHER_ID]: {
    id: LAUNCHER_ID,
    effects: [{ kind: "action", activation: "quick", effect: [{ op: "extra_damage", amount: 2, dtype: "explosive", target: "target" }] }],
  },
};
const launcher = { affordances: [grantedAffordance(LAUNCHER_ID, 0, { name: "Hex Launcher" })] };

function roomWith(args: { dice?: number[]; combatants: Combatant[] }) {
  const feed: FeedResolution[] = [];
  const room = new EncounterRoom({
    encounterId: "enc-headless-about",
    initial: emptyEncounter("enc-headless-about", "enc-headless-about", "2d-square"),
    dice: scriptedDiceSource(args.dice ?? []),
    overlay: OVERLAY,
    feed: recordingFeed(feed),
  });
  const socket = new CaptureSocket();
  const aid = room.join(socket, "a");
  for (const c of args.combatants) {
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  const wire = () =>
    socket.received.flatMap((m) => (m.type === "encounter_change" && m.resolution !== undefined ? [m.resolution as FeedResolution] : []));
  return { room, aid, feed, wire };
}

describe("2.1: every bespoke rider records about.actor and about.action", () => {
  test("self (Hide), contest (Search) and a kind-only generic resolution (Overcharge)", () => {
    // Hide needs no hostile line of sight, so it runs alone; Overcharge needs the actor's own turn.
    const alone = roomWith({ combatants: [unit("atk", 0)] });
    alone.room.handle(alone.aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "atk" } });
    alone.room.handle(alone.aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: alone.aid, combatantId: "atk" } });
    alone.room.handle(alone.aid, { type: "encounter_intent", intent: { type: "request_overcharge", actor: "atk" } });
    const hidden = unit("foe", 3, { base: { allegiance: "npc" }, statuses: [{ name: "Hidden", expiry: { kind: "until_removed" } }] });
    const search = roomWith({ dice: [15, 5], combatants: [unit("atk", 0), hidden] });
    search.room.handle(search.aid, { type: "encounter_intent", intent: { type: "request_search", actor: "atk", target: "foe" } });
    expect([...alone.feed, ...search.feed].map((r) => [r.kind, r.about])).toEqual([
      ["hide", { actor: "atk", action: "hide" }],
      ["overcharge", { actor: "atk", action: "overcharge" }],
      ["search", { actor: "atk", action: "search" }],
    ]);
  });

  test("deploy: a drone and a mine name themselves as the item; a detonation is the deployer's, with the mine as the item", () => {
    const { room, aid, feed } = roomWith({ dice: [15, 15], combatants: [unit("atk", 0), unit("foe", 4, { base: { allegiance: "npc" } })] });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_deploy_drone", actor: "atk", mintedId: "drone1", name: "Turret Drone", at: { grid: "square", x: 1, y: 0 } } });
    room.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_deploy_mine", actor: "atk", mintedId: "mine1", name: "Thermite Mine", at: { grid: "square", x: 0, y: 1 }, burstRadius: 1, damage: 3, damageType: "explosive" },
    });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_detonate_mine", actor: "atk", target: "mine1" } });
    expect(feed.map((r) => [r.kind, r.about])).toEqual([
      ["deploy_drone", { actor: "atk", action: "deploy_drone", item: { name: "Turret Drone" } }],
      ["deploy_mine", { actor: "atk", action: "deploy_mine", item: { name: "Thermite Mine" } }],
      ["mine_detonation", { actor: "atk", action: "mine_detonation", item: { name: "Thermite Mine" } }],
    ]);
    // The detonation removes the mine it names, so the feed's names come from before the apply too.
    expect(feed[2]!.names?.mine1).toBe("Thermite Mine");
  });

  test("GM damage records the GM sentinel as its actor, with the target", () => {
    const { room, aid, feed } = roomWith({ combatants: [unit("foe", 0, { base: { allegiance: "npc" } })] });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_gm_damage", target: "foe", amount: 5, damageType: "kinetic" } });
    expect(feed.map((r) => [r.kind, r.about])).toEqual([["gm_damage", { actor: "gm", action: "gm_damage", targets: ["foe"] }]]);
  });
});

describe("the dice-rolled turn-edge ticks reach the feed (orchestrator ruling 2026-09-25, option B)", () => {
  test("a turn-start save_ends re-save is a feed card naming the status it rolled against; a status expiry is not", () => {
    const stunned = unit("atk", 0, { statuses: [{ name: "Stunned", expiry: { kind: "save_ends", stat: "hull" } }, { name: "Slowed", expiry: { kind: "turn", edge: "end", who: "target" }, appliedTurn: 0 }] });
    const { room, aid, feed } = roomWith({ dice: [15], combatants: [stunned] });
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
    expect(feed.map((r) => [r.kind, r.about])).toEqual([["save_ends", { actor: "atk", action: "save_ends" }]]);
    expect(feed[0]!.steps.find((s) => s.op === "save")).toMatchObject({ ends: "Stunned", result: "pass" });
    // The turn end expires Slowed: bookkeeping, no card.
    room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: aid, combatantId: "atk" } });
    expect(room.state.combatants["atk"]!.statuses.map((st) => st.name)).not.toContain("Slowed"); // the expiry really ran
    expect(feed.map((r) => r.kind)).toEqual(["save_ends"]);
  });
});

describe("2.2/2.3: an activation names its item, and its own rider damage is sourced", () => {
  test("a PC's activation records about.item off the frozen affordance name, and the extra_damage source names it", () => {
    const { room, aid, feed } = roomWith({ combatants: [unit("atk", 0, { base: launcher }), unit("foe", 2, { base: { allegiance: "npc" } })] });
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "atk", action: `${LAUNCHER_ID}:0`, target: "foe" } });
    expect(feed).toHaveLength(1);
    expect(feed[0]!.about).toEqual({ actor: "atk", action: `${LAUNCHER_ID}:0`, item: { name: "Hex Launcher", id: LAUNCHER_ID }, targets: ["foe"] });
    expect(feed[0]!.steps.find((s) => s.op === "damage")).toMatchObject({ source: { kind: "rider", name: "Hex Launcher" } });
  });

  test("a class-tier hostile's activation reveals its item (decisions/0207): both sinks name it whole, exactly as at 'loadout'", () => {
    for (const disclosure of [undefined, "loadout"] as (DisclosureLevel | undefined)[]) {
      const foe = unit("foe", 0, {
        kind: "npc",
        ...(disclosure !== undefined ? { disclosure } : {}),
        base: { ...launcher, allegiance: "npc", npcFeatures: [{ id: LAUNCHER_ID, name: "Hex Launcher", type: "System" }] },
      });
      const { room, aid, feed, wire } = roomWith({ combatants: [foe, unit("pc", 2)] });
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_activate", actor: "foe", action: `${LAUNCHER_ID}:0`, target: "pc" } });
      const expected: ResolutionAbout = { actor: "foe", action: `${LAUNCHER_ID}:0`, item: { name: "Hex Launcher", id: LAUNCHER_ID }, targets: ["pc"] };
      expect({ disclosure, revealed: room.state.combatants.foe!.revealedFeatureIds }).toEqual({ disclosure, revealed: disclosure === undefined ? [LAUNCHER_ID] : undefined });
      for (const [sink, r] of [["feed", feed[0]], ["wire", wire()[0]]] as const) {
        expect({ disclosure, sink, about: r?.about }).toEqual({ disclosure, sink, about: expected });
        expect({ disclosure, sink, source: r?.steps.find((s) => s.op === "damage") }).toMatchObject({ disclosure, sink, source: { source: { kind: "rider", name: "Hex Launcher" } } });
      }
    }
  });
});

describe("2.4: about is not folded", () => {
  test("undo restores the exact pre-state and redo the exact post-state of a Hide", () => {
    const { room, aid } = roomWith({ combatants: [unit("atk", 0)] });
    const before = structuredClone(room.state);
    room.handle(aid, { type: "encounter_intent", intent: { type: "request_hide", actor: "atk" } });
    const after = structuredClone(room.state);
    expect(after).not.toEqual(before);
    room.handle(aid, { type: "encounter_undo" });
    expect(room.state).toEqual(before);
    room.handle(aid, { type: "encounter_redo" });
    expect(room.state).toEqual(after);
  });
});
