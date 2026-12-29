/**
 * NPC weapon ON-HIT riders over the `lvtt` command surface (`npc-gaps` 2.11), through the shipped
 * core-rulebook sidecar. The Spacer's Gravity Rifle: "[rules text omitted]
 *
 * ."
 *
 * An Assault with the Spacer template and the Gravity Rifle stands on 1,1; an Everest stands on
 * 7,1; a second Assault stands between them on 4,1. The hit forces a Hull save, the failed save
 * pulls the Everest west until the Assault in the line stops it on 5,1, and that collision knocks it
 * Prone (ending beside the Assault also Engages it). Undo puts the Everest back on 7,1 without Prone.
 *
 * Dice: to-hit d20 15 (+1 vs Evasion 8, a hit), the rifle's one Accuracy d6, the Everest's Hull save
 * d20 1 (a fail). The rifle prints no damage. The Everest declines Brace.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-on-hit";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 1, 1], coreRulebookSidecar: true });
  gm = world.gm;
  packs = await mkdtemp(join(tmpdir(), "lvtt-npc-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function everest(): Promise<{ pos: JsonRecord; statuses: string[] }> {
  const t = expectOk(await enc("show", "--json")).json!.state.combatants.t;
  return { pos: { x: t.pos.x, y: t.pos.y }, statuses: (t.statuses ?? []).map((s: { name: string }) => s.name) };
}

test("the Gravity Rifle's failed Hull save pulls the target until the Assault in the line stops it, and the collision knocks it Prone; undo reverses both", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "Target Pilot", "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Bullseye", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--npc", "assault", "--template", "spacer", "--feature", "npcf_gravity_rifle_spacer", "--packs", packs, "--name", "Spacer", "--combatant-id", "s"));
  expectOk(await enc("add", "--npc", "assault", "--packs", packs, "--name", "Wall", "--combatant-id", "w"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Bullseye", "--combatant-id", "t"));
  expectOk(await enc("place", "--combatant", "s", "--to", "1,1"));
  expectOk(await enc("place", "--combatant", "w", "--to", "4,1"));
  expectOk(await enc("place", "--combatant", "t", "--to", "7,1"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "s"));
  const weapons = expectOk(await enc("show", "--json")).json!.state.combatants.s.base.weapons as { id: string; instanceId?: string }[];
  const rifle = weapons.find((w) => w.id === "npcf_gravity_rifle_spacer")!;

  expect(await everest()).toEqual({ pos: { x: 7, y: 1 }, statuses: [] });
  expectOk(await enc("attack", "s", "t", "--weapon", rifle.instanceId ?? rifle.id, "--choice", "brace:t=decline"));
  // Ending next to the Assault in the line also Engages it.
  expect(await everest()).toEqual({ pos: { x: 5, y: 1 }, statuses: ["Prone", "Engaged"] });

  expectOk(await enc("undo"));
  expect(await everest()).toEqual({ pos: { x: 7, y: 1 }, statuses: [] });
});
