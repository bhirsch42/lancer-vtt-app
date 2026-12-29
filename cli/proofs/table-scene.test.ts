/**
 * The table scene over the `lvtt game` ws-client surface (website-shell 2.1, `decisions/0203` §2):
 * the GM puts an encounter on the table, switches to another, drops back to narrative, and undoes
 * each step; a player is refused; the scene survives a restart through `session.json`; and a world
 * saved with the retired `activeEncounterId` pointer boots onto that encounter's scene.
 */
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

const NARRATIVE = { kind: "narrative" };
const onTable = (encounterId: string) => ({ kind: "encounter", encounterId });

test("table scene: set an encounter, switch, go narrative, undo each; players refused; persisted", async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"] });
  const gm = world.gm;
  const scene = async () => expectOk(await gm("game", "show-table-scene", "--json")).json!.tableScene;

  // A fresh world starts narrative.
  expect(await scene()).toEqual(NARRATIVE);

  // Put an encounter on the table, then switch to another, then back to narrative.
  expect(expectOk(await gm("game", "set-table-scene", "hangar-bay", "--json")).json!.tableScene).toEqual(onTable("hangar-bay"));
  expect(await scene()).toEqual(onTable("hangar-bay"));
  expectOk(await gm("game", "set-table-scene", "catwalk", "--json"));
  expect(await scene()).toEqual(onTable("catwalk"));
  expectOk(await gm("game", "set-table-scene", "--narrative", "--json"));
  expect(await scene()).toEqual(NARRATIVE);

  // `game show` reports it too.
  expect(expectOk(await gm("game", "show", "--json")).json!.game.tableScene).toEqual(NARRATIVE);

  // Usage: exactly one of an id or --narrative.
  expectExit(await gm("game", "set-table-scene", "--json"), 2);
  expectExit(await gm("game", "set-table-scene", "catwalk", "--narrative", "--json"), 2);

  // Undo walks each step back: narrative → catwalk → hangar-bay → narrative.
  expectOk(await gm("game", "undo", "--json"));
  expect(await scene()).toEqual(onTable("catwalk"));
  expectOk(await gm("game", "undo", "--json"));
  expect(await scene()).toEqual(onTable("hangar-bay"));
  expectOk(await gm("game", "undo", "--json"));
  expect(await scene()).toEqual(NARRATIVE);
  // …and redo puts the encounter back.
  expectOk(await gm("game", "redo", "--json"));
  expect(await scene()).toEqual(onTable("hangar-bay"));

  // GM-only: a player cannot change what the table sees. The CLI refuses a non-GM credential
  // before sending (exit 3); the server's own `game_command` gate is `gmOnlyRefusal.integration.test.ts`.
  const refused = expectExit(await world.as("alice")("game", "set-table-scene", "--narrative", "--json"), 3);
  expect(refused.stderr).toContain("GM-only");
  expect(await scene()).toEqual(onTable("hangar-bay"));

  // Persisted with the world: on disk, and still on the table after a restart.
  const session = JSON.parse(await readFile(join(world.dir, "session.json"), "utf8")).state;
  expect(session.tableScene).toEqual(onTable("hangar-bay"));
  expect(session).not.toHaveProperty("activeEncounterId");
  await world.restart();
  expect(await scene()).toEqual(onTable("hangar-bay"));
});

test("table scene: a world saved with an active encounter boots onto that encounter's scene", async () => {
  world = await ProofWorld.up({
    seed: async (dir) => {
      const path = join(dir, "session.json");
      const file = JSON.parse(await readFile(path, "utf8"));
      file.state.activeEncounterId = "hangar-bay";
      await writeFile(path, JSON.stringify(file));
    },
  });
  expect(expectOk(await world.gm("game", "show-table-scene", "--json")).json!.tableScene).toEqual(onTable("hangar-bay"));
});
