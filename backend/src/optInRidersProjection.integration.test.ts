/**
 * The broadcast/wire proof for the server-side `requiresOptIn` rider discovery projection
 * (`encounterPreRollProjection.ts`'s `projectWithPreRollChoices`, `optInRiders` sidecar). Shaped like
 * `preRollChoices.integration.test.ts` — asserting on the DECODED wire payload a viewer's socket
 * receives, never on internal server state — and driven against the REAL `t_stormbringer:1` pack
 * entry rather than a synthetic fixture. `t_stormbringer:1` is Launcher-gated
 * (`match.weaponType: "Launcher"`), so a non-Launcher weapon on the SAME mech is the natural
 * negative control: it proves the projection honours the clause's weapon `match` rather than
 * listing every `requiresOptIn` rider unconditionally.
 *
 * Deliberately does NOT exercise firing the rider through a real resolution — that's
 * `optInProjectionAgreement.test.ts` (`packages/rules`) and `resolve.optIn.test.ts`'s job. This
 * file stays at the ENUMERATION boundary only.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { emptyEncounter, type Combatant, type ProjectedEncounterState } from "@lancer-vtt/domain";
import { parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY, type OverlayEntry } from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

function loadStormbringer(): OverlayEntry {
  const path = join(import.meta.dir, "../../packs/core-rulebook/sidecar/overlay/t_stormbringer-1.json");
  const raw: unknown = JSON.parse(readFileSync(path, "utf8"));
  const gated = parseOverlayEntry(raw);
  if (!gated.success) throw new Error(`t_stormbringer:1 sidecar entry failed the schema gate: ${gated.error}`);
  return gated.data;
}

const OVERLAY = { ...SEED_OVERLAY, "t_stormbringer:1": loadStormbringer() };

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

/** A Stormbringer-carrying mech with BOTH a Launcher and a non-Launcher weapon — the eligible/ineligible pair lives on ONE combatant. */
function stormbringerMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, saveTarget: 13, allegiance: "pc",
      weapons: [
        { id: "mw_test_launcher", name: "Test Launcher", type: "Launcher", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 },
        { id: "mw_test_rifle", name: "Test Rifle", type: "Rifle", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 },
      ],
      pilotEffectIds: ["t_stormbringer:1"],
    },
    pos: { grid: "square", x: 0, y: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

/** An ordinary mech with a Launcher weapon and NO Stormbringer talent — the negative-space carrier (same weapon type, no talent). */
function plainMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11, allegiance: "pc",
      weapons: [{ id: "mw_plain_launcher", name: "Plain Launcher", type: "Launcher", mount: "Main", damage: { count: 1, sides: 6, bonus: 0, type: "explosive" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
    },
    pos: { grid: "square", x: 5, y: 5 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    controllerSlotId: "alice",
  };
}

describe("requiresOptIn rider discovery projection (optional-effect-prompts Phase 2)", () => {
  test("a Stormbringer carrier's Launcher weapon projects the Prone rider; its OWN non-Launcher weapon and a non-carrier both get nothing", () => {
    const room = new EncounterRoom({
      encounterId: "opt-in-riders",
      initial: emptyEncounter("opt-in-riders", "opt-in-riders"),
      dice: scriptedDiceSource([]),
      overlay: OVERLAY,
      roleOf: (id) => (id === "gm" ? "gm" : "player"),
    });
    const gm = new FakeSocket();
    const alice = new FakeSocket();
    const gmId = room.join(gm, "gm");
    const aliceId = room.join(alice, "alice");

    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: stormbringerMech("A") } });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: plainMech("P") } });

    const aliceState = alice.last("encounter_change")!.state as ProjectedEncounterState;

    // The eligible weapon: the rider is projected with the full answer key.
    const launcherRiders = aliceState.optInRiders?.["A"]?.["mw_test_launcher"];
    expect(launcherRiders).toBeDefined();
    // `default: true` is NOT a literal chosen here — it is `t_stormbringer:1`'s AUTHORED
    // `optInDefault`, read off the real sidecar entry this file loads above and carried
    // the whole way to the broadcast. So this line pins the authored-default provenance end to
    // end: re-author that entry to `false` and this reddens, which is exactly what should happen.
    // (What it does NOT pin is engine behaviour — the engine stays fail-closed regardless of
    // this value; the entry's own entry test is where that layer separation is proven.)
    expect(launcherRiders).toEqual([{ key: "optIn:stormbringer_prone", name: "stormbringer_prone", label: "Stormbringer Prone", default: true }]);

    // NEGATIVE CONTROL: the SAME carrier's non-Launcher weapon gets NOTHING — this is what
    // proves the projection honours `match.weaponType`, not just "does this attacker have the
    // talent." Breaking the weapon-match filter (enumerating unconditionally) would redden
    // this specific assertion while leaving the positive assertion above green.
    expect(aliceState.optInRiders?.["A"]?.["mw_test_rifle"]).toBeUndefined();

    // A non-carrier with the SAME weapon TYPE gets nothing either — no entry at all.
    expect(aliceState.optInRiders?.["P"]).toBeUndefined();

    // The GM's own broadcast sees the same projection (GM visibility is a superset, never less).
    const gmState = gm.last("encounter_change")!.state as ProjectedEncounterState;
    expect(gmState.optInRiders?.["A"]?.["mw_test_launcher"]).toEqual(launcherRiders);
  });
});
