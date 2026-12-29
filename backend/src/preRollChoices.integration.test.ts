/**
 * The broadcast/wire proof for the server-side
 * pre-roll-choices discovery projection (`encounterPreRollProjection.ts`'s `projectWithPreRollChoices`).
 * Modeled on `backend/src/fogOfWarWire.integration.test.ts`'s shape (asserting on the
 * DECODED wire payload a viewer's socket receives, never on internal server state) but
 * driven directly through a gated `EncounterRoom` (a hand-rolled `roleOf` — GM/player — the
 * same minimal wiring `sidecarRuntimeLoading.integration.test.ts` uses), the way
 * `backend/src/walkingArmoryPrompt.integration.test.ts` constructs the Walking Armory
 * overlay fixture directly rather than routing it through `WorldRooms`' pack/sidecar
 * pipeline (built for tag sidecars, not talent entries).
 *
 * Proves:
 *   - A Walking Armory carrier's (`t_walking_armory:1` + a MAIN ranged weapon) projected
 *     `state.preRollChoices` carries EXACTLY the same `walking_armory:ammo` prompt (id +
 *     options) the live mid-resolution prompt would raise — `walkingArmoryPrompt.integration
 *     .test.ts`'s own `[thumper, shock, mag]` proof, now discoverable pre-target.
 *   - A non-Walking-Armory carrier gets NOTHING projected (no entry at all).
 *   - **The key-stability pin, proven end to end (not a hardcoded-string tautology):**
 *     populating `RequestAttack.choices` with the DISCOVERED `promptId` (read off the wire
 *     payload, never a literal the test hardcodes) actually suppresses the live prompt AND
 *     drives the chosen ammo's damage type through a real resolution — proving the
 *     projected key is byte-equal to what `interpretChoose` looks up at resolve time, not
 *     merely string-equal to a copy this test guessed.
 */
import { describe, expect, spyOn, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { destroyedItemResourceKey, emptyEncounter, type Combatant, type ProjectedEncounterState } from "@lancer-vtt/domain";
import { allowMalformedEntry, parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

function loadWalkingArmory(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_walking_armory-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`walking_armory entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

/**
 * A hand-built `OverlayEntry` —
 * constructed literally, NOT through `parseOverlayEntry`, so it can carry a shape the
 * schema would reject. Its declared-phase `triggered` clause's `condition` uses
 * `has_capability` with an out-of-vocabulary `capability` value: `CAPABILITY_PREDICATES`
 * (`packages/rules/src/encounter/effects/predicate.ts`) is a plain lookup object keyed by
 * the closed `Capability` union, so `CAPABILITY_PREDICATES["bogus-capability"]` is
 * `undefined`, and calling it (`undefined(c)`) throws a `TypeError` — from `condition`
 * evaluation, which `fireTrigger` runs BEFORE `interpretEffect` ever sees this clause's
 * (empty) `effect` array.
 *
 * **Load-bearing: this throw is dice-independent.** It never reaches a dice draw at all —
 * not merely "isn't affected by which dice come up," but structurally upstream of any
 * `input.dice` read. Do NOT induce the throw via dice EXHAUSTION instead: giving the probe a
 * non-exhausting dice source would then turn this test green for the wrong reason, silently
 * erasing the swallow-detection coverage it exists to provide.
 */
// Malformed on purpose, so it is exempt from the test-overlay schema check (`overlayCheck.ts`).
const THROW_PROBE_ENTRY = allowMalformedEntry({
  id: "throw-probe:1",
  effects: [
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared" },
      condition: { op: "has_capability", who: "self", capability: "bogus-capability" },
      effect: [],
    },
  ],
} as unknown as OverlayEntry);

const OVERLAY = { ...SEED_OVERLAY, "t_walking_armory:1": loadWalkingArmory(), "throw-probe:1": THROW_PROBE_ENTRY };

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

/** A Walking-Armory-carrying mech (pilotEffectIds) + a MAIN ranged weapon — the RAW gate `walkingArmoryPrompt.integration.test.ts` also uses. Owned by `alice`. */
function waMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      weapons: [{ id: "mw_rifle", name: "Assault Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      pilotEffectIds: ["t_walking_armory:1"],
      // Ammo Case I as spawn freezes it (`freezeLimitedSystemPools`): the talent offers a round only while the Case holds charges.
      equippedSystems: [{ id: "ms_walking_armory_1", instanceId: "talentsystem:0", name: "Ammo Case", tags: [{ id: "tg_limited", val: 6 }] }],
      affordances: [{ key: "ms_walking_armory_1", source: { kind: "effect", entityId: "ms_walking_armory_1" }, limited: { max: 6, pool: "ms_walking_armory_1" } }],
    },
    pos: { grid: "square", x: 0, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

/** An ordinary mech with a ranged weapon and NO Walking Armory — the negative-space carrier. Owned by `alice` too, so both are equally visible to her. */
function plainMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain", name: "Plain Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
    },
    pos: { grid: "square", x: 5, y: 5 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

/** A mech carrying the hand-built `throw-probe:1` pilot effect (the dice-independent throw fixture) + a MAIN ranged weapon. Owned by `alice`. */
function throwMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_throw", name: "Throw Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 }],
      pilotEffectIds: ["throw-probe:1"],
    },
    pos: { grid: "square", x: 1, y: 1 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

/** The attack's target — far enough from `waMech`'s cell that Shock's disk-1 splash never catches it (mirrors `walkingArmoryPrompt.integration.test.ts`'s own `plainTarget`). */
function target(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "npc" },
    pos: { grid: "square", x: 3, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

describe("pre-roll-choices discovery projection (ammo-preselect-inspector Phase 1(i))", () => {
  test("a Walking Armory carrier's ammo choice is projected pre-target; a non-WA carrier gets nothing; the discovered key suppresses the live prompt end-to-end", () => {
    const room = new EncounterRoom({
      encounterId: "pre-roll",
      initial: emptyEncounter("pre-roll", "pre-roll"),
      dice: scriptedDiceSource([15, 3]),
      overlay: OVERLAY,
      roleOf: (id) => (id === "gm" ? "gm" : "player"),
    });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const gmId = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: waMech("A") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainMech("P") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: target("B") } });

    // ── Broadcast/wire proof: alice's own decoded `encounter_change` payload ──────────

    const aliceState = alice.last("encounter_change")!.state as ProjectedEncounterState;
    const waPrompts = aliceState.preRollChoices?.["A"]?.["mw_rifle"];
    expect(waPrompts).toBeDefined();
    expect(waPrompts).toHaveLength(1);
    const waPrompt = waPrompts![0]!;
    expect(waPrompt.options.map((o) => o.id)).toEqual(["thumper", "shock", "mag"]);
    expect(waPrompt.options.map((o) => o.label)).toEqual(["Thumper", "Shock", "Mag"]);
    // The projected `promptId`/`prompt` are the atom's own `walking_armory:ammo` string —
    // the SAME literal `walkingArmoryPrompt.integration.test.ts` pins for the live prompt.
    expect(waPrompt.promptId).toBe("walking_armory:ammo");
    expect(waPrompt.prompt).toBe("walking_armory:ammo");

    // The non-WA carrier gets NOTHING projected — no entry at all, not an empty one.
    expect(aliceState.preRollChoices?.["P"]).toBeUndefined();

    // The GM's own broadcast sees the same projection (GM visibility is a superset, never less).
    const gmState = gm.last("encounter_change")!.state as ProjectedEncounterState;
    expect(gmState.preRollChoices?.["A"]?.["mw_rifle"]).toEqual(waPrompts);

    // ── The key-stability pin: exercise the DISCOVERED key end to end ────────────────

    room.handle(aliceId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aliceId, combatantId: "A" } });
    const promptsBeforeFire = alice.received.filter((m) => m.type === "encounter_prompt").length;
    const hpBefore = room.state.combatants["B"]!.current.hp;

    room.handle(aliceId, {
      type: "encounter_intent",
      intent: {
        type: "request_attack",
        attacker: "A",
        target: { kind: "unit", id: "B" },
        weapon: "mw_rifle",
        accuracy: 0,
        choices: {
          // The DISCOVERED key from the wire payload above — never a hardcoded literal —
          // populated exactly the way the inspector does.
          [waPrompt.promptId]: "shock",
          // Pre-decline B's OWN separate Brace reaction offer (an unrelated defender-side
          // decision this same hit raises) so the resolution completes in one round-trip —
          // not part of what this test is proving, just plumbing to reach a completed HP drop.
          "brace:B": "decline",
        },
      },
    });

    // No NEW `encounter_prompt` reached alice — the preselected answer suppressed the
    // mid-resolution round-trip the un-answered case (`walkingArmoryPrompt.integration
    // .test.ts`) would have raised for the exact same carrier/weapon.
    const promptsAfterFire = alice.received.filter((m) => m.type === "encounter_prompt").length;
    expect(promptsAfterFire).toBe(promptsBeforeFire);

    // The resolution actually completed (damage landed) — not silently swallowed.
    expect(room.state.combatants["B"]!.current.hp).toBeLessThan(hpBefore);
  });
});

describe("a probe failure logs loudly, deduped, and never breaks the broadcast (preroll-projection-silent-failure Phase 1)", () => {
  test("previewAttackDeclaredChoice throwing for one combatant is logged once across several broadcasts, and the OTHER combatants' sidecars + the broadcast itself stay intact", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const room = new EncounterRoom({
        encounterId: "pre-roll-throw",
        initial: emptyEncounter("pre-roll-throw", "pre-roll-throw"),
        dice: scriptedDiceSource([15, 3]),
        overlay: OVERLAY,
        roleOf: (id) => (id === "gm" ? "gm" : "player"),
      });
      const gm = new FakeSocket();
      const alice = new FakeSocket();
      const gmId = room.join(gm, "gm");
      room.join(alice, "alice");

      // FOUR separate broadcasts (one per `add_combatant`, each fanned out to BOTH sockets —
      // 8 probe attempts on "T" total once it exists) — the throwing combatant "T" is added
      // FIRST so every subsequent broadcast re-runs its failing probe again.
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: throwMech("T") } });
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: waMech("A") } });
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainMech("P") } });
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: target("B") } });

      // (a) The broadcast survived: "T" itself landed on the wire (no crash), and "A"'s
      // UNRELATED sidecar (a real, successfully-projected Walking Armory ammo prompt) is
      // completely intact — one bad entry never suppresses another combatant's own
      // projection or the broadcast that carries it.
      const state = alice.last("encounter_change")!.state as ProjectedEncounterState;
      expect(state.combatants["T"]).toBeDefined();
      expect(state.preRollChoices?.["T"]).toBeUndefined(); // the failed probe projects nothing, not a crash
      expect(state.preRollChoices?.["A"]?.["mw_rifle"]).toBeDefined();
      expect(state.preRollChoices!["A"]!["mw_rifle"]![0]!.promptId).toBe("walking_armory:ammo");

      // (b) console.warn named the failing probe + combatant id + weapon key.
      expect(warn).toHaveBeenCalled();
      const messages = warn.mock.calls.map((c) => String(c[0]));
      expect(messages.some((m) => m.includes("previewAttackDeclaredChoice") && m.includes("failed for combatant T (mw_throw)"))).toBe(true);

      // (c) Deduped: the SAME (probe, combatantId, weapon key) failure recurs on every one of
      // the four broadcasts above, across BOTH sockets (8 probe attempts total) — still
      // exactly ONE warning, not one per broadcast.
      expect(warn).toHaveBeenCalledTimes(1);
    } finally {
      warn.mockRestore();
    }
  });
});

describe("a weapon System Trauma destroyed is skipped by the pre-roll probes (rv2-destroyed-weapon-fallback)", () => {
  test("the destroyed key projects no preRollChoices/optInRiders entry and raises no probe warning; the live sibling still projects", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    try {
      const room = new EncounterRoom({
        encounterId: "pre-roll-destroyed",
        initial: emptyEncounter("pre-roll-destroyed", "pre-roll-destroyed"),
        dice: scriptedDiceSource([15, 3]),
        overlay: OVERLAY,
        roleOf: (id) => (id === "gm" ? "gm" : "player"),
      });
      const gm = new FakeSocket();
      const alice = new FakeSocket();
      const gmId = room.join(gm, "gm");
      room.join(alice, "alice");

      // A Walking Armory carrier with TWO main ranged weapons; System Trauma destroyed the first.
      const a = waMech("A");
      a.base.weapons = [
        ...a.base.weapons!,
        { id: "mw_second", name: "Second Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], mount: "Main", ap: false, overkill: false, reliable: 0 },
      ];
      a.current = { ...a.current, resources: { [destroyedItemResourceKey("mw_rifle")]: 1 } };
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: a } });
      room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: target("B") } });

      const state = alice.last("encounter_change")!.state as ProjectedEncounterState;
      expect(state.preRollChoices?.["A"]?.["mw_second"]).toBeDefined();
      expect(state.preRollChoices?.["A"]?.["mw_rifle"]).toBeUndefined();
      expect(state.optInRiders?.["A"]?.["mw_rifle"]).toBeUndefined();
      const probeWarnings = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.includes("pre-roll-choices probe"));
      expect(probeWarnings).toEqual([]);
    } finally {
      warn.mockRestore();
    }
  });
});
