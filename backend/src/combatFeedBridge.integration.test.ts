/**
 * Integration proof for the **server-side encounter → game feed bridge**. Combat resolutions +
 * command activity happen on `/ws/encounter`, but the durable shared feed lives on `/ws/game`;
 * `WorldRooms.boot` wires the bridge so an encounter's outcomes land in the **game feed** (what
 * COMMS.app reads) AND in the durable world folder.
 *
 * No websocket here — it drives the room objects directly (the bridge is room-to-room, server-side),
 * mirroring the encounter room's fake-socket unit tests.
 */
import { describe, expect, test } from "bun:test";
import { emptyEncounter, type Combatant, type DisclosureLevel } from "@lancer-vtt/domain";
import { scriptedDiceSource } from "@lancer-vtt/rules";
import { FEED_TAIL_CAP, decode, type EncounterServerMessage, type SystemFeedEntry } from "@lancer-vtt/shared";
import { WorldRooms } from "./world/rooms";
import { InMemoryWorldStore } from "./world/memoryStore";
import type { RoomSocket } from "./commandRoom";

const slot = (id: string, name: string, role: "gm" | "player") => ({
  id,
  name,
  role,
  viewState: { activeBanner: null },
});

/** A fresh store with a GM + a player slot defined (no password). */
function freshStore() {
  return InMemoryWorldStore.fixture({
    session: {
      state: {
        schemaVersion: 1,
        id: "g",
        name: "Bridge Test",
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

/** A minimal encounter-room socket that drops every broadcast (we only assert on the GAME feed). */
class SinkSocket implements RoomSocket {
  send(): void {}
}

/** Captures every encoded frame this socket receives, decoded, for wire-level asserts. */
class CaptureSocket implements RoomSocket {
  readonly messages: EncounterServerMessage[] = [];
  send(data: string): void {
    this.messages.push(decode<EncounterServerMessage>(data));
  }
}

/** Find the first `encounter_change` carrying a resolution witness — every fixture below fires exactly one. */
function resolutionFrame(messages: EncounterServerMessage[]): Extract<EncounterServerMessage, { type: "encounter_change" }> {
  return messages.find(
    (m): m is Extract<EncounterServerMessage, { type: "encounter_change" }> => m.type === "encounter_change" && "resolution" in m && m.resolution !== undefined,
  )!;
}

/** A minimal mech combatant (no frozen weapons → the resolver's fallback 1d6 kinetic strike). */
function mech(id: string, name: string): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: { maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc" },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

/**
 * A mech carrying one named, identified RANGED weapon (for `about.weapon` asserts). The range is
 * load-bearing since `comms-attack-reaction-cards` 1.2: a rangeless profile resolves as melee and
 * records `about.weapon.melee`, which is not what a fixture named "Rifle" means.
 */
function mechWithWeapon(id: string, name: string, weapon: { id: string; name: string }): Combatant {
  return {
    id,
    kind: "mech",
    name,
    base: {
      maxHp: 15, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      weapons: [{ id: weapon.id, name: weapon.name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, range: [{ kind: "range", val: 10 }] }],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

/** Place a fixture on the square grid — a RANGED attack measures range, so both ends need a cell. */
function placed(c: Combatant, x: number): Combatant {
  return { ...c, pos: { grid: "square", x, y: 0 } };
}

/**
 * A hostile NPC carrying one named weapon, at a given GM disclosure level (absent ⇒ default
 * "class", `disclosureOf`'s own default).
 *
 * `accuracy` freezes the weapon's own innate Accuracy/Difficulty (`WeaponProfile.accuracy`, NPC
 * weapons only) — set it to make `ToHitStep.accuracyContributions` non-empty, which is the field
 * the source redaction has to reach on the to-hit side. **It costs an extra dice draw** (one d6
 * per point), so a fixture that sets it must lengthen its `scriptedDiceSource` script to match or
 * the source throws "exhausted".
 */
function npcAttacker(id: string, name: string, weapon: { id: string; name: string; disclosure?: DisclosureLevel; accuracy?: number }): Combatant {
  return {
    id,
    kind: "npc",
    name,
    base: {
      maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "npc",
      weapons: [{ id: weapon.id, name: weapon.name, damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0, ...(weapon.accuracy !== undefined ? { accuracy: weapon.accuracy } : {}) }],
    },
    current: { hp: 10, heat: 0 },
    statuses: [],
    ...(weapon.disclosure !== undefined ? { disclosure: weapon.disclosure } : {}),
  };
}

/** Every `name` a resolution's recorded SOURCES put in front of a reader — the accuracy
 *  itemization on each `to_hit`/`save` plus every `damage` step's provenance. */
function sourceNames(steps: readonly unknown[]): string[] {
  const out: string[] = [];
  for (const s of steps as { op: string; accuracyContributions?: { name: string }[]; source?: { name: string } }[]) {
    for (const c of s.accuracyContributions ?? []) out.push(c.name);
    if (s.source) out.push(s.source.name);
  }
  return out;
}

/** Every `damage.source` on a resolution, for the `id`-is-gone assertions. */
function damageSources(steps: readonly unknown[]): { kind: string; name: string; id?: string }[] {
  return (steps as { op: string; source?: { kind: string; name: string; id?: string } }[]).flatMap((s) => (s.op === "damage" && s.source ? [s.source] : []));
}

describe("combat → game feed bridge (WorldRooms)", () => {
  test("a resolution + a deploy bridge into the game feed, and survive a restart", async () => {
    const store = freshStore();
    // d20=15 (hit), fallback 1d6 = 4 — a deterministic attack on the resolved encounter.
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });

    const room = world.resolveEncounter("enc-bridge");
    const aid = room.join(new SinkSocket(), "gm");
    // `resolveEncounter` on a fresh id yields an empty encounter, so deploy both combatants first.
    for (const c of [mech("atk", "Attacker"), mech("def", "Defender")]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, accuracy: 0 } }),
    );

    // The game feed (the COMMS payload) carries the bridged combat resolution as a system card.
    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const resolutions = feed.filter((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution");
    expect(resolutions).toHaveLength(1);
    const res = resolutions[0]!;
    expect(res.authorSlotId).toBe("gm");
    expect(res.resolution).toBeDefined();
    expect(res.resolution!.kind).toBe("attack");
    expect(res.resolution!.steps.length).toBeGreaterThan(0);
    expect(res.resolution!.names).toMatchObject({ atk: "Attacker", def: "Defender" });

    // …and the deploys are command-activity lines stamped with the acting slot's display name.
    const commands = feed.filter((e): e is SystemFeedEntry => e.kind === "system" && e.event === "command");
    expect(commands.map((c) => c.text)).toEqual(["GM: Deployed unit — Attacker", "GM: Deployed unit — Defender"]);

    // A clean restart (2nd WorldRooms off the SAME store) rehydrates the feed tail — proving the
    // bridge wrote through to feed.jsonl, not just memory.
    const world2 = await WorldRooms.boot(store, { hostKey: "gm" });
    const tail = world2.game.feedSnapshot();
    expect(tail.some((e) => e.kind === "system" && e.event === "resolution")).toBe(true);
    expect(tail.filter((e) => e.kind === "system" && e.event === "command")).toHaveLength(2);
    expect(tail.length).toBeLessThanOrEqual(FEED_TAIL_CAP);
  });
});

describe("resolution-narration 1.1 — the `about` breadcrumb, both sinks", () => {
  test("a PC's named-weapon attack records `about` (actor, action, weapon, targets) on both the encounter socket and the bridged feed entry", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-about-pc");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [placed(mechWithWeapon("atk", "Attacker", { id: "w_rifle", name: "Rifle" }), 0), placed(mech("def", "Defender"), 2)]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk", target: { kind: "unit", id: "def" }, weapon: "w_rifle", accuracy: 0 } }),
    );

    const wire = resolutionFrame(socket.messages);
    expect(wire.resolution!.about).toBeDefined();
    expect(wire.resolution!.about!.actor).toBe("atk");
    expect(wire.resolution!.about!.action).toBe("skirmish");
    expect(wire.resolution!.about!.weapon).toEqual({ name: "Rifle", id: "w_rifle" });
    expect(wire.resolution!.about!.targets).toEqual(["def"]);

    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about).toBeDefined();
    expect(feedRes.resolution!.about!.actor).toBe("atk");
    expect(feedRes.resolution!.about!.weapon).toEqual({ name: "Rifle", id: "w_rifle" });
    expect(feedRes.resolution!.about!.targets).toEqual(["def"]);
  });

  test("a hostile NPC at default ('class') disclosure reveals the weapon it fires (decisions/0207): `about.weapon` names it on both sinks, and the unit's revealed set holds it", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-about-npc-class");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    // No `disclosure` set — `disclosureOf`'s documented default for a never-disclosed NPC is "class".
    for (const c of [npcAttacker("foe", "Goblin", { id: "w_claw", name: "Claw" }), mech("target", "Target")]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    expect(room.state.combatants.foe!.revealedFeatureIds).toBeUndefined();
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "foe", target: { kind: "unit", id: "target" }, weapon: "w_claw", accuracy: 0 } }),
    );

    expect(room.state.combatants.foe!.disclosure).toBeUndefined();
    expect(room.state.combatants.foe!.revealedFeatureIds).toEqual(["w_claw"]);
    const wire = resolutionFrame(socket.messages);
    expect(wire.resolution!.about).toMatchObject({ actor: "foe", action: "skirmish", weapon: { name: "Claw", id: "w_claw" } });

    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about!.weapon).toMatchObject({ name: "Claw", id: "w_claw" });
  });

  test("the same NPC shape at 'loadout' disclosure keeps `about.weapon` on both sinks", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-about-npc-loadout");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [npcAttacker("foe2", "Goblin Two", { id: "w_claw", name: "Claw", disclosure: "loadout" }), mech("target2", "Target Two")]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "foe2", target: { kind: "unit", id: "target2" }, weapon: "w_claw", accuracy: 0 } }),
    );

    // The Claw is rangeless, which resolves as melee (`isRangedAttack`), so the disclosed record
    // carries `melee` too (`comms-attack-reaction-cards` 1.2).
    const wire = resolutionFrame(socket.messages);
    expect(wire.resolution!.about!.weapon).toEqual({ name: "Claw", id: "w_claw", melee: true });

    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about!.weapon).toEqual({ name: "Claw", id: "w_claw", melee: true });
  });

  test("a TECH attack records NO `about.weapon` (resolution-narration 2.3) — its `intent.weapon` is an ACTION id, and running it through `selectWeapon` produced a weapon that never fired", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-about-tech");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    // The attacker DOES carry a real weapon — the point being that a tech attack must not record
    // it. Before 2.3, `aboutWeaponFor` ran `act_invade` through `selectWeapon`, which cannot find
    // an action id in `base.weapons` and fell through to this loadout's first entry (or, for a
    // weaponless attacker, to `FALLBACK_WEAPON`'s "Unarmed strike" — the shape a real
    // `cli/proofs/tech-invade.test.ts` capture actually produced). Either way the narrator would have
    // said "fires the Rifle at Defender" about an attack that fired no weapon.
    // Both PLACED (a tech attack is Sensors-gated and needs line of sight, unlike the weapon
    // attacks above) and the target HOSTILE (`tech-board-targeting`'s willing-ally-Invade wall).
    const attacker: Combatant = { ...mechWithWeapon("atk3", "Attacker", { id: "w_rifle", name: "Rifle" }), pos: { grid: "square", x: 0, y: 0 } };
    const defender = mech("def3", "Defender");
    defender.base.allegiance = "npc";
    defender.pos = { grid: "square", x: 2, y: 0 };
    for (const c of [attacker, defender]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk3", target: { kind: "unit", id: "def3" }, weapon: "act_invade", accuracy: 0, tech: true, choices: { invade_option: "fragment_signal" } } }),
    );

    const wire = resolutionFrame(socket.messages);
    expect(wire.resolution!.about).toBeDefined();
    expect(wire.resolution!.about!.actor).toBe("atk3");
    expect(wire.resolution!.about!.weapon).toBeUndefined();
    expect(wire.resolution!.about!.targets).toEqual(["def3"]);
    // The to-hit really did go against E-Defense — i.e. this is the tech path, not a weapon
    // attack that happened to omit its weapon.
    const toHit = (wire.resolution!.steps as { op: string; vs?: string }[]).find((s) => s.op === "to_hit");
    expect(toHit?.vs).toBe("edef");

    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about!.weapon).toBeUndefined();
  });

  test("a PC's Invade records `about.techOption` on both sinks (comms-attack-reaction-cards 1.3)", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15]) });
    const room = world.resolveEncounter("enc-about-tech-option-pc");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    const attacker: Combatant = { ...mech("atk5", "Attacker"), pos: { grid: "square", x: 0, y: 0 } };
    const defender = mech("def5", "Defender");
    defender.base.allegiance = "npc";
    defender.pos = { grid: "square", x: 2, y: 0 };
    for (const c of [attacker, defender]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk5", target: { kind: "unit", id: "def5" }, weapon: "act_invade", accuracy: 0, tech: true, choices: { invade_option: "fragment_signal" } } }),
    );

    const expected = { id: "fragment_signal", name: "Fragment Signal", action: "Invade" };
    expect(resolutionFrame(socket.messages).resolution!.about!.techOption).toEqual(expected);
    await world.game.feedSettled();
    const feedRes = world.game.feedSnapshot().find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    expect(feedRes.resolution!.about!.techOption).toEqual(expected);
  });

  test("a class-disclosure hostile's Invade keeps `about.techOption` but reads the `undisclosed feature` sentinel, id dropped, on both sinks; at 'loadout' it reads true", async () => {
    for (const disclosure of [undefined, "loadout"] as const) {
      const store = freshStore();
      const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15]) });
      const room = world.resolveEncounter(`enc-about-tech-option-npc-${disclosure ?? "class"}`);
      const socket = new CaptureSocket();
      const aid = room.join(socket, "gm");
      const foe: Combatant = { ...npcAttacker("foe6", "Goblin", { id: "w_claw", name: "Claw", ...(disclosure ? { disclosure } : {}) }), pos: { grid: "square", x: 0, y: 0 } };
      const target: Combatant = { ...mech("tgt6", "Target"), pos: { grid: "square", x: 2, y: 0 } };
      for (const c of [foe, target]) {
        await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
      }
      await Promise.resolve(
        room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "foe6", target: { kind: "unit", id: "tgt6" }, weapon: "act_invade", accuracy: 0, tech: true, choices: { invade_option: "fragment_signal" } } }),
      );

      const expected = disclosure === undefined ? { name: "undisclosed feature", action: "Invade" } : { id: "fragment_signal", name: "Fragment Signal", action: "Invade" };
      expect({ disclosure, wire: resolutionFrame(socket.messages).resolution!.about!.techOption }).toEqual({ disclosure, wire: expected });
      await world.game.feedSettled();
      const feedRes = world.game.feedSnapshot().find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
      expect({ disclosure, feed: feedRes.resolution!.about!.techOption }).toEqual({ disclosure, feed: expected });
    }
  });

  // ── the RECORDED SOURCES, the other half of the same disclosure rule
  // (`accuracy-contribution-weapon-redaction` 1.3) ──────────────────────────────────────────────
  //
  // Dropping `about.weapon` (the four tests above) hid the breadcrumb and nothing else: the STEPS
  // named the same weapon independently, through `ToHitStep.accuracyContributions[].name` (the
  // weapon's raw id, when an NPC weapon has innate Accuracy/Difficulty) and `DamageStep.source`
  // (`{ name: weapon.name, id: weapon.id }`, on every hit). So the receipt printed `DAMAGE   Claw`
  // for a combatant whose loadout the dossier had just locked. `broadcastResolution` now runs
  // `redactUndisclosedSteps` immediately after `redactHiddenWeapon`, behind the SAME disclosure
  // predicate (`classTierMasked`), once, before either sink.
  //
  // **The red witness for that call site is these tests with it removed** — (i) then fails on
  // `source.name`, because the resolver really does record the true name and nothing else in the
  // stack would hide it. Recorded as a commit hash in the tracker, per
  // `docs/agents/memories/test-evidence-discipline.md`.
  //
  // The GM socket is the one joined below, deliberately: the redaction is VIEWER-AGNOSTIC (one
  // feed record for every reader; the COMMS card renders off it with no encounter state loaded),
  // so the GM's own receipt reads the sentinel too and reads the real name on the inspector
  // instead. See the project's Settled 1 — this is not a regression to re-file.

  test("(i) a class-disclosure NPC's own attack reveals its weapon first, so every recorded source names it on both sinks (decisions/0207)", async () => {
    const store = freshStore();
    // d20=15, the Bombard-shaped innate Difficulty's own d6, then the 1d6 damage die.
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 2, 4]) });
    const room = world.resolveEncounter("enc-sources-npc-class");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [npcAttacker("foe", "Goblin", { id: "w_claw", name: "Claw", accuracy: -1 }), mech("target", "Target")]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "foe", target: { kind: "unit", id: "target" }, weapon: "w_claw", accuracy: 0 } }),
    );

    const wire = resolutionFrame(socket.messages);
    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    for (const [label, steps] of [["wire", wire.resolution!.steps], ["feed", feedRes.resolution!.steps]] as const) {
      expect({ sink: label, names: sourceNames(steps) }).toEqual({ sink: label, names: ["w_claw", "Claw"] });
      expect({ sink: label, json: JSON.stringify(steps).includes("undisclosed") }).toEqual({ sink: label, json: false });
    }
  });

  test("(ii) the same NPC at 'loadout' disclosure keeps the real weapon name AND id on every recorded source, both sinks", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 2, 4]) });
    const room = world.resolveEncounter("enc-sources-npc-loadout");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [npcAttacker("foe2", "Goblin Two", { id: "w_claw", name: "Claw", accuracy: -1, disclosure: "loadout" }), mech("target2", "Target Two")]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "foe2", target: { kind: "unit", id: "target2" }, weapon: "w_claw", accuracy: 0 } }),
    );

    const wire = resolutionFrame(socket.messages);
    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    for (const [label, steps] of [["wire", wire.resolution!.steps], ["feed", feedRes.resolution!.steps]] as const) {
      expect({ sink: label, names: sourceNames(steps) }).toEqual({ sink: label, names: ["w_claw", "Claw"] });
      expect({ sink: label, sources: damageSources(steps) }).toEqual({ sink: label, sources: [{ kind: "weapon", name: "Claw", id: "w_claw" }] });
      expect({ sink: label, json: JSON.stringify(steps).includes("undisclosed") }).toEqual({ sink: label, json: false });
    }
  });

  test("(iii) a PC's attack is byte-identical to the profile — the walk consults no set for a non-NPC actor", async () => {
    const store = freshStore();
    const world = await WorldRooms.boot(store, { hostKey: "gm", diceFor: () => scriptedDiceSource([15, 4]) });
    const room = world.resolveEncounter("enc-sources-pc");
    const socket = new CaptureSocket();
    const aid = room.join(socket, "gm");
    for (const c of [placed(mechWithWeapon("atk4", "Attacker", { id: "w_rifle", name: "Rifle" }), 0), placed(mech("def4", "Defender"), 2)]) {
      await Promise.resolve(room.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } }));
    }
    await Promise.resolve(
      room.handle(aid, { type: "encounter_intent", intent: { type: "request_attack", attacker: "atk4", target: { kind: "unit", id: "def4" }, weapon: "w_rifle", accuracy: 0 } }),
    );

    const wire = resolutionFrame(socket.messages);
    await world.game.feedSettled();
    const feed = world.game.feedSnapshot();
    const feedRes = feed.find((e): e is SystemFeedEntry => e.kind === "system" && e.event === "resolution")!;
    for (const [label, steps] of [["wire", wire.resolution!.steps], ["feed", feedRes.resolution!.steps]] as const) {
      expect({ sink: label, sources: damageSources(steps) }).toEqual({ sink: label, sources: [{ kind: "weapon", name: "Rifle", id: "w_rifle" }] });
    }
  });
});
