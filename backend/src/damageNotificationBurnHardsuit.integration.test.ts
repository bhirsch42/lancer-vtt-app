/**
 * **A Stealth Hardsuit pilot who burns stops being Invisible**
 * (`projects/damage-outside-the-reaction-window.md` Phase 1, `decisions/0175`).
 *
 * RAW, Core p.106: *"They cease to be Invisible if they take **any** damage."* Before this project
 * the hardsuit's `on:"damage"` clause could fire from exactly one site — the attack interception
 * window — so a pilot who failed a burn check took the damage and stayed Invisible. Phase 1 adds
 * the notification site on the trigger bus (`resolveDamageTrigger`) and wires it at the burn
 * tick: `tickBurnInto` reports the burned combatant (`Resolved.damaged`) and
 * `fireDamageTakenInto` fires its clauses against the post-damage state.
 *
 * **Why the room boundary.** The fire lives in the referee's `end_turn` hook chain
 * (`refereeCommand.ts`), and the clause lives in the shipped sidecar. A rules-tier test of
 * `resolveDamageTrigger` passes by construction; only a real room, a real `spawnPilot` and the
 * real sidecar prove the carrier reaches the site. The sidecar is merged the way `WorldRooms.boot`
 * merges it — the same load path `optInActionRidersRealCarriers.integration.test.ts` uses.
 *
 * **Where the step lands.** The removal is its OWN plan entry (`kind: "damage_trigger"`),
 * immediately after the burn tick's `burn_tick` entry and inside the same `end_turn` plan — it is
 * fired after the tick commits, never folded into the tick's steps (`decisions/0175`: fire
 * against post-commit state).
 *
 * **Dice.** A level-2 pilot's ENGINEERING check reads GRIT (+1). The burn tick is the only draw
 * in this `end_turn` chain: a `1` fails (2 vs DC 10), a `20` passes. The trailing `99`s are a
 * tripwire — a draw past the tick would read a 99 and pass a check nobody expected.
 *
 * **Red witness, measured 2026-09-24.** Deleting the one line `fireDamageTakenInto(exec, ctx,
 * tick.damaged);` from `tickBurnInto` takes this file to 3 pass / 1 fail: the fail-leg test
 * reds at `expect(invisible(room)).toBe(false)` (Received: true). The setup test and both
 * controls stay green, which is what makes them controls — the pass-leg control is the same
 * fixture with a passing check, and the pre-fix control is the same failing tick against the
 * shipped overlay with the clause removed.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { decode, unwrap, type EncounterServerMessage } from "@lancer-vtt/shared";
import { emptyEncounter, squareCell, type PilotData, type ResolvedStep } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  requireSidecarContent,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnPilot,
  type LoadedOverlay,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";
import type { RoleOf } from "./commandRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const roleOf: RoleOf = (slot) => (slot === "gm" ? "gm" : "player");

const STEALTH_HARDSUIT = "pg_stealth_hardsuit";

// The whole-pack `requireSidecarContent` needs the NPC `.lcp` merged in too — see
// `packs/core-rulebook/entries/pilot-gear/stealth-hardsuit.test.ts`'s identical note.
const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const SHIPPED: LoadedOverlay = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/** The shipped overlay with the hardsuit's dispersal clause removed — the world before `decisions/0166`. */
const WITHOUT_DISPERSAL: LoadedOverlay = {
  ...SHIPPED,
  [STEALTH_HARDSUIT]: { ...SHIPPED[STEALTH_HARDSUIT]!, effects: SHIPPED[STEALTH_HARDSUIT]!.effects.filter((e) => e.kind !== "triggered") },
};

function pilotData(): PilotData {
  return {
    id: "p-raven",
    callsign: "RAVEN",
    name: "Raven",
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: {},
    licenses: [],
    coreBonuses: [],
    gear: [STEALTH_HARDSUIT],
    printedMechs: {},
    mechs: [],
    owner: "actor-1",
  };
}

/**
 * A room holding one REAL `spawnPilot`'d dismounted pilot wearing the hardsuit, alice's, carrying
 * 2 marked burn. The pilot is activated and turns Invisible through the hardsuit's real Quick
 * action — so the status under test comes from the shipped content, not the fixture.
 */
function arena(encounterId: string, opts: { d20: number; overlay?: LoadedOverlay }) {
  const spawned = unwrap(spawnPilot({ combatantId: "P", pilotData: pilotData(), compendium }));
  const pilot = { ...spawned, controllerSlotId: "alice", pos: squareCell(0, 0), current: { ...spawned.current, burn: 2 } };
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId, "2d-square"),
    roleOf,
    dice: scriptedDiceSource([opts.d20, 99, 99]),
    overlay: opts.overlay ?? SHIPPED,
  });
  const gmId = room.join(new FakeSocket(), "gm");
  const aliceId = room.join(new FakeSocket(), "alice");
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: pilot } });
  room.handle(gmId, { type: "encounter_command", seq: 2, command: { type: "activate_unit", actorId: gmId, combatantId: "P" } });
  room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_activate", actor: "P", action: `${STEALTH_HARDSUIT}:0` } });
  return { room, aliceId };
}

const invisible = (room: EncounterRoom): boolean => room.state.combatants["P"]!.statuses.some((s) => s.name === "Invisible");
const hp = (room: EncounterRoom): number => room.state.combatants["P"]!.current.hp;
const endTurn = (room: EncounterRoom, aliceId: string) =>
  room.handle(aliceId, { type: "encounter_intent", intent: { type: "request_end_turn", combatantId: "P" } });
const removesInvisible = (steps: readonly ResolvedStep[]): boolean =>
  steps.some((s) => s.op === "status_remove" && s.target === "P" && s.status === "Invisible");

describe("a Stealth Hardsuit pilot's Invisibility disperses on a failed burn tick", () => {
  test("setup holds: the real spawn carries the hardsuit, and its real Quick action made the pilot Invisible", () => {
    const { room } = arena("hardsuit-burn-setup", { d20: 1 });
    expect(room.state.combatants["P"]!.kind).toBe("pilot");
    expect(room.state.combatants["P"]!.base.pilotGearEffectIds).toContain(STEALTH_HARDSUIT);
    expect(invisible(room)).toBe(true);
  });

  test("the tick fails, the pilot takes the burn, and a damage_trigger entry right after the tick removes Invisible", () => {
    const { room, aliceId } = arena("hardsuit-burn-fail", { d20: 1 });
    const hpBefore = hp(room);
    const logBefore = room.retainedLog().length;

    endTurn(room, aliceId);

    expect(hp(room)).toBe(hpBefore - 2);
    expect(invisible(room)).toBe(false);
    const entries = room.retainedLog().slice(logBefore);
    const tickAt = entries.findIndex((e) => e.kind === "burn_tick");
    expect(tickAt).toBeGreaterThanOrEqual(0);
    const next = entries[tickAt + 1]!;
    expect(next.kind).toBe("damage_trigger");
    expect(removesInvisible(next.steps)).toBe(true);
    // Exactly one damage fire in the whole chain — the bus site is the only one that ran.
    expect(entries.filter((e) => e.kind === "damage_trigger")).toHaveLength(1);
    // The tick's own steps are untouched by the fire.
    expect(removesInvisible(entries[tickAt]!.steps)).toBe(false);
  });
});

describe("controls — the same fixture where the dispersal must NOT happen", () => {
  test("the tick passes: the burn clears, no damage is taken, and the pilot stays Invisible", () => {
    const { room, aliceId } = arena("hardsuit-burn-pass", { d20: 20 });
    const hpBefore = hp(room);
    const logBefore = room.retainedLog().length;

    endTurn(room, aliceId);

    expect(hp(room)).toBe(hpBefore);
    expect(room.state.combatants["P"]!.current.burn ?? 0).toBe(0);
    expect(invisible(room)).toBe(true);
    expect(room.retainedLog().slice(logBefore).some((e) => e.kind === "damage_trigger")).toBe(false);
  });

  test("pre-fix content: the same failing tick against an overlay without the dispersal clause leaves the pilot Invisible", () => {
    const { room, aliceId } = arena("hardsuit-burn-no-clause", { d20: 1, overlay: WITHOUT_DISPERSAL });
    const hpBefore = hp(room);

    endTurn(room, aliceId);

    expect(hp(room)).toBe(hpBefore - 2);
    expect(invisible(room)).toBe(true);
  });
});
