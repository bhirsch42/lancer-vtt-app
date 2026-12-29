/**
 * The narrative backdrop over the `lvtt game` ws-client surface (narrative-backdrop 1.1): the GM
 * pins a codex place by name, the readout carries its designation, a non-place and an unknown ref
 * are refused, clear and undo work, a player is refused, and the backdrop survives a restart.
 */
import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const SEED_CODEX = join(import.meta.dir, "../../codex/session-one.codex.json");

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

test("backdrop: set by name, read out, refused for a non-place, cleared, undone; players refused; persisted", async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"], seed: (dir) => copyFile(SEED_CODEX, join(dir, "codex.json")) });
  const gm = world.gm;
  const backdrop = async () => expectOk(await gm("game", "backdrop", "--json")).json!.backdrop;

  expect(await backdrop()).toBeNull();

  // A name substring resolves like `lvtt codex show`; the readout is the stage's lines.
  const set = expectOk(await gm("game", "backdrop", "--set", "Verdig", "--json")).json!;
  expect(set.backdrop).toBe("verdigris");
  expect(set.readout).toEqual({
    name: "Verdigris",
    designation: "C-621c · CHARTER AC-2",
    details: ["RING 10", "CASCADE LINE"],
  });
  const human = expectOk(await gm("game", "backdrop"));
  expect(human.stdout).toContain("backdrop: verdigris — VERDIGRIS");
  expect(expectOk(await gm("game", "show", "--json")).json!.game.backdrop).toBe("verdigris");

  // Only a place; an unknown ref fails; both flags is a usage error. None of them change it.
  expect(expectExit(await gm("game", "backdrop", "--set", "union", "--json"), 1).stderr).toContain("only a place");
  expectExit(await gm("game", "backdrop", "--set", "nowhere-at-all", "--json"), 1);
  expectExit(await gm("game", "backdrop", "--set", "verdigris", "--clear", "--json"), 2);
  expect(await backdrop()).toBe("verdigris");

  // Clear, then undo the clear.
  expect(expectOk(await gm("game", "backdrop", "--clear", "--json")).json!.backdrop).toBeNull();
  expectOk(await gm("game", "undo", "--json"));
  expect(await backdrop()).toBe("verdigris");

  // GM-only.
  expectExit(await world.as("alice")("game", "backdrop", "--clear", "--json"), 3);
  expect(await backdrop()).toBe("verdigris");

  // Persisted with the world.
  const session = JSON.parse(await readFile(join(world.dir, "session.json"), "utf8")).state;
  expect(session.backdrop).toBe("verdigris");
  await world.restart();
  expect(await backdrop()).toBe("verdigris");
});
