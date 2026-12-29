/**
 * **A Barrage shot's declared-phase spatial halt must be answerable**, proven over the real
 * `EncounterRoom`.
 *
 * The hang this guards: the room resolves EVERY intent interactively (`refereeIntent.ts`'s `cfg`,
 * unconditional), so a declared-phase `move_self_toward_target` whose halt condition is met
 * (`toward: "chosen"`, or `upTo: true`) raises a `needs_decision` with `answerKind: "direction"`.
 * The client answers by re-submitting the **echoed intent** with the picked cell recorded on it —
 * and the echoed intent is the ORIGINAL wire intent (`refereeIntent`'s `{ ...intent, recordedDice
 * }`), not the `RequestAttack` shot synthesized from it. If `RequestBarrage` carries no
 * `reactionToward` field the answer has nowhere to ride: the prompt re-raises forever and the
 * Barrage never resolves. A Hunter with an Auxiliary melee weapon Barraging is an utterly ordinary
 * table action, so this hangs live encounters.
 *
 * **Both shipped carriers are covered**, because they exercise the two different halt shapes:
 *   - `t_hunter:1` (`upTo: true`, the MAGNITUDE pick): the direction is engine-derived (`toward`
 *     defaults to `"target"`), and the answered cell caps how far.
 *   - `t_siege_specialist:2` (`toward: "chosen"`, the DIRECTION pick).
 *
 * Both are loaded from the REAL shipped sidecar overlay JSON through the REAL `parseOverlayEntry`
 * gate — not hand-copied fixtures, so a re-author that drops `upTo` / `toward: "chosen"` makes
 * these tests stop arming the halt loudly rather than quietly.
 *
 * The other half — an intent shape that STILL cannot carry a direction answer degrading instead of
 * hanging — lives at the engine seam it belongs to:
 * `packages/rules/src/encounter/unanswerableDirectionDegrade.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyEncounter, type Combatant, type WeaponProfile } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket recording every decoded message. */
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

/**
 * Load a REAL shipped overlay entry off `packs/core-rulebook/sidecar/overlay` through the REAL
 * `parseOverlayEntry` gate, so these tests track the shipped clause rather than a hand-copied twin.
 */
function shippedEntry(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${slug}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const HUNTER = shippedEntry("t_hunter-1");
const SIEGE = shippedEntry("t_siege_specialist-2");
const OVERLAY = { ...SEED_OVERLAY, [HUNTER.id]: HUNTER, [SIEGE.id]: SIEGE };

/** Two Auxiliary melee weapons — what `t_hunter:1`'s `match` gates on (`mount`/`weaponType`). */
const auxMelee = (id: string): WeaponProfile => ({
  id, name: `Aux Melee ${id}`, type: "Melee", mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
});
/** Two Cannons — what `t_siege_specialist:2`'s `loadout_has_weapon_type` condition gates on. */
const cannon = (id: string): WeaponProfile => ({
  id, name: `Cannon ${id}`, type: "Cannon", mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
  range: [{ kind: "range", val: 10 }],
});

const carrier = (talentId: string, weapons: WeaponProfile[]): Combatant =>
  ({
    id: "atk", kind: "mech", name: "atk",
    pos: { grid: "square", x: 0, y: 0 },
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, allegiance: "pc",
      pilotEffectIds: [talentId],
      weapons,
    },
    current: { hp: 20, heat: 0 },
    statuses: [],
  });

const npcTarget = (id: string, x: number): Combatant =>
  ({
    id, kind: "npc", name: id, pos: { grid: "square", x, y: 0 },
    base: { maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 20, heat: 0 }, statuses: [],
  });

function room(talentId: string, weapons: WeaponProfile[]) {
  const r = new EncounterRoom({
    encounterId: `enc-barrage-dir-${Math.random().toString(36).slice(2)}`,
    initial: emptyEncounter("enc-barrage-dir", "enc-barrage-dir", "2d-square"),
    dice: scriptedDiceSource([15, 4, 15, 4]),
    overlay: OVERLAY,
  });
  const a = new FakeSocket();
  const aid = r.join(a, "a");
  // `d1` sits 3 spaces off along +x — far enough that `t_siege_specialist:2`'s adjacent-disk
  // `for_each` enumerates nobody (so it draws no save dice), and far enough that a genuine
  // 3-space Lunge is measurable.
  for (const c of [carrier(talentId, weapons), npcTarget("d1", 3)]) {
    r.handle(aid, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: aid, combatant: c } });
  }
  r.handle(aid, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: aid, combatantId: "atk" } });
  return { room: r, a, aid };
}

// The opener names its committed mounts (token-command-menu 3.2); the carrier freezes no
// `base.mounts`, so the shot's weapon is its own mount.
const barrageShot = (weapon: string) =>
  ({ type: "request_barrage", attacker: "atk", weapon, mounts: [weapon] as string[], target: { kind: "unit", id: "d1" }, accuracy: 0 }) as const;

describe("a Barrage shot's declared-phase direction halt round-trips through the real room", () => {
  test("t_hunter:1 (upTo) — leg 1 prompts with an ANSWERABLE echoed barrage intent; leg 2's answered cell caps the Lunge short of the authored 3", () => {
    const { room: r, a, aid } = room("t_hunter:1", [auxMelee("w1"), auxMelee("w2")]);

    // -- leg 1: the unanswered shot halts. Nothing applied - a genuine pause, not a failure.
    r.handle(aid, { type: "encounter_intent", intent: barrageShot("w1") });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.promptId).toBe("move_toward:atk");
    expect(prompt!.prompt.answerKind).toBe("direction");
    expect(prompt!.prompt.who).toBe("atk"); // the ATTACKER moves, not the target
    // The load-bearing assertion: the echoed intent is the BARRAGE, and a barrage can carry the
    // answer. An echoed shape with no slot for it is exactly the hang.
    const echoed = prompt!.prompt.intent;
    if (echoed.type !== "request_barrage") throw new Error(`expected the echoed intent to be the barrage, got ${echoed.type}`);
    expect(r.state.combatants["d1"]!.current.hp).toBe(20);
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });

    // -- leg 2: answer with a cell ONE space in, well short of the authored `dist: 3`.
    r.handle(aid, {
      type: "encounter_intent",
      intent: { ...echoed, reactionToward: { grid: "square", x: 1, y: 0 } },
    });

    // Landed exactly where asked - the "up to" magnitude, not the fixed 3 (which would be (2,0),
    // the don't-end-on-the-target backoff). This is the whole point of the Lunge's `upTo`.
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 1, y: 0 });
    // ...and the shot itself resolved: the scripted to-hit + damage landed.
    expect(r.state.combatants["d1"]!.current.hp).toBe(16);
    expect(r.retainedLog().filter((e) => e.tier === "resolution")).toHaveLength(1);
  });

  test("t_siege_specialist:2 (toward: chosen) - the PRE-EXISTING twin round-trips identically: the answered cell IS the heading", () => {
    const { room: r, a, aid } = room("t_siege_specialist:2", [cannon("c1"), cannon("c2")]);

    r.handle(aid, { type: "encounter_intent", intent: barrageShot("c1") });
    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.answerKind).toBe("direction");
    const echoed = prompt!.prompt.intent;
    if (echoed.type !== "request_barrage") throw new Error(`expected the echoed intent to be the barrage, got ${echoed.type}`);
    expect(r.state.combatants["d1"]!.current.hp).toBe(20);

    // Impact is `dist: 1` with a freely-chosen heading - pick a direction that is NOT toward the
    // target (d1 is at +x), so a passing assertion can't be explained by a default toward-target
    // walk.
    r.handle(aid, {
      type: "encounter_intent",
      intent: { ...echoed, reactionToward: { grid: "square", x: 0, y: 3 } },
    });

    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 1 });
    expect(r.state.combatants["d1"]!.current.hp).toBe(16);
  });

  test("POSITIVE CONTROL - the SAME t_hunter:1 clause fired as an ordinary request_attack still raises the same prompt (the addendum widened the answer path; it did not disable the halt)", () => {
    const { room: r, a, aid } = room("t_hunter:1", [auxMelee("w1"), auxMelee("w2")]);

    r.handle(aid, {
      type: "encounter_intent",
      intent: { type: "request_attack", attacker: "atk", weapon: "w1", target: { kind: "unit", id: "d1" }, accuracy: 0 },
    });

    const prompt = a.last("encounter_prompt");
    expect(prompt).toBeDefined();
    expect(prompt!.prompt.answerKind).toBe("direction");
    expect(prompt!.prompt.promptId).toBe("move_toward:atk");
    expect(prompt!.prompt.intent.type).toBe("request_attack");
    expect(r.state.combatants["d1"]!.current.hp).toBe(20);
    expect(r.state.combatants["atk"]!.pos).toEqual({ grid: "square", x: 0, y: 0 });
  });
});
