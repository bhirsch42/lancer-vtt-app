/**
 * `lvtt encounter status add` with no `--expiry` gives an engine-known status its fixed RAW
 * duration. Game night 2026-09-23: the GM applied Braced to Little Red Bus by hand and it never
 * expired (it was still there in round 2), because a hand-applied status defaulted to
 * `until_removed`. Fixed in f78a3874 (`rawStatusDefaults`); this pins the CLI verb the table used.
 *
 * RAW (Core, "Reactions", Brace): "until the end of your next turn". Core p.77: most statuses and
 * conditions last as long as their source says, so a status with no fixed duration (Impaired)
 * keeps `until_removed`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "status-raw-default";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function statusesOf(id: string): Promise<{ name: string; expiry: JsonRecord }[]> {
  return expectOk(await enc("show", "--json")).json!.state.combatants[id].statuses;
}

async function names(id: string): Promise<string[]> {
  return (await statusesOf(id)).map((s) => s.name);
}

test("a hand-applied Braced ends at the end of the carrier's next turn; Impaired stays until removed", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Bus", "--name", "Brin", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Little Red Bus", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Little Red Bus", "--combatant-id", "lrb"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Assault", "--combatant-id", "npc"));

  // Applied during Little Red Bus's own turn, so "your next turn" is the following one.
  expectOk(await enc("activate-unit", "lrb"));
  expectOk(await enc("status", "add", "--combatant", "lrb", "--status", "Braced"));
  expectOk(await enc("status", "add", "--combatant", "lrb", "--status", "Impaired"));
  const applied = await statusesOf("lrb");
  expect(applied.find((s) => s.name === "Braced")!.expiry).toEqual({ kind: "turn", edge: "end", who: "target" });
  expect(applied.find((s) => s.name === "Impaired")!.expiry).toEqual({ kind: "until_removed" });

  // Survives the end of the turn it was applied in, and the whole round after.
  expectOk(await enc("end-turn", "lrb"));
  expectOk(await enc("activate-unit", "npc"));
  expectOk(await enc("end-turn", "npc"));
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "lrb"));
  expect(await names("lrb")).toEqual(expect.arrayContaining(["Braced", "Impaired"]));

  // Gone at the end of Little Red Bus's next turn; Impaired stays.
  expectOk(await enc("end-turn", "lrb"));
  const after = await names("lrb");
  expect(after).not.toContain("Braced");
  expect(after).toContain("Impaired");
});
