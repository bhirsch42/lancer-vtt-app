/**
 * `lvtt roster undo` / `redo` over the wire. The roster room files every inverse under a
 * `pilot:<id>` or `mech:<id>` scope (`scopeOfRosterCommand`), so the verb names one: `--mech <id>`
 * walks that mech's build edits, `--pilot <ref>` the pilot record. Before the verbs carried a
 * scope they sent the default `""`, which no roster command files into, so undo was always a no-op.
 *
 * Everything runs as the GM (host key). No dice.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";
import { EXIT } from "../src/report";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("roster undo/redo round-trip a pilot edit and a mech edit, each in its own scope", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Wrench", "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Patchwork", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "rename-mech", "--pilot", pilot, "--mech", mech, "--name", "Scrapheap"));
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));

  const show = async () => expectOk(await gm("roster", "show", "--pilot", pilot, "--json")).json!.pilot;
  expect((await show()).level).toBe(2);
  expect((await show()).mechs[0].name).toBe("Scrapheap");

  // The mech-scoped undo reverses the rename and leaves the later level edit alone.
  const mechUndo = expectOk(await gm("roster", "undo", "--mech", mech, "--json")).json!;
  expect(mechUndo.noop).toBe(false);
  expect(mechUndo.scope).toBe(`mech:${mech}`);
  expect((await show()).mechs[0].name).toBe("Patchwork");
  expect((await show()).level).toBe(2);

  // The pilot-scoped undo (by callsign) reverses the level edit.
  expect(expectOk(await gm("roster", "undo", "--pilot", "Wrench", "--json")).json!.noop).toBe(false);
  expect((await show()).level).toBe(0);

  // Redo re-applies each in its scope.
  expect(expectOk(await gm("roster", "redo", "--pilot", pilot, "--json")).json!.noop).toBe(false);
  expect((await show()).level).toBe(2);
  expect(expectOk(await gm("roster", "redo", "--mech", mech, "--json")).json!.noop).toBe(false);
  expect((await show()).mechs[0].name).toBe("Scrapheap");

  // Nothing left to redo in the mech scope.
  expect(expectOk(await gm("roster", "redo", "--mech", mech, "--json")).json!.noop).toBe(true);
});

test("roster undo without a scope is a usage error", async () => {
  expectExit(await gm("roster", "undo", "--json"), EXIT.usage);
});
