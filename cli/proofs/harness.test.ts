/**
 * The proof harness's own contract: a world boots on a real server, each actor authenticates as
 * who it says, output and exit codes come back intact, restart keeps the world folder, and
 * `down` removes it.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, expectRejected } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld | undefined;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

test("a world boots with the seeded slots, and the GM's calls return exit code, output and --json", async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"], worldName: "Harness World" });
  const game = expectOk(await world.gm("game", "ls", "--json")).json!;
  expect(game.slots.map((s: { id: string }) => s.id)).toEqual(["gm", "alice"]);
  const session = await Bun.file(join(world.dir, "session.json")).json();
  expect(session.state.name).toBe("Harness World");

  const human = expectOk(await world.gm("game", "ls"));
  expect(human.json).toBeUndefined();
  expect(human.stdout).toContain("alice");
});

test("a failed --json call carries the stderr error record, and usage errors keep their own exit code", async () => {
  world = await ProofWorld.up();
  const missing = expectRejected(await world.gm("roster", "delete-pilot", "--pilot", "nope", "--json"), "nope");
  expect(missing.error?.ok).toBe(false);
  expectExit(await world.gm("encounter", "move", "--encounter", "e"), EXIT.usage);
});

test("world.as authenticates as the player slot, not the GM", async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"] });
  const refused = await world.as("alice")("game", "define-slot", "--name", "Nope");
  expectExit(refused, EXIT.transport);
  expect(refused.stderr).toContain('authenticated as "player", not gm');
  expectOk(await world.gm("game", "define-slot", "--name", "Bob"));
});

test("world.cli passes only the credential it is given", async () => {
  world = await ProofWorld.up({ playerSlots: ["alice"] });
  const asFlag = await world.cli({ LVTT_HOST_KEY: "gm" })("game", "define-slot", "--name", "Nope", "--as", "alice");
  expectExit(asFlag, EXIT.transport);
});

test("restart keeps the world folder; down removes it", async () => {
  world = await ProofWorld.up();
  const pilot = expectOk(await world.gm("roster", "create-pilot", "--callsign", "Keep", "--name", "Keep", "--json")).json!;
  await world.restart();
  const roster = expectOk(await world.gm("roster", "ls", "--json")).json!;
  expect(JSON.stringify(roster)).toContain(pilot.pilotId);
  const dir = world.dir;
  expect(existsSync(join(dir, "session.json"))).toBe(true);
  await world.down();
  world = undefined;
  expect(existsSync(dir)).toBe(false);
});

test("up refuses a second world while one is live, so a repeated boot cannot orphan a backend", async () => {
  world = await ProofWorld.up();
  await expect(ProofWorld.up()).rejects.toThrow(`a world is still live (${world.dir})`);
  await world.down();
  world = await ProofWorld.up();
  expectOk(await world.gm("game", "ls", "--json"));
});

test("world.binary runs the real lvtt process against the same world", async () => {
  world = await ProofWorld.up();
  const r = await world.binary({ LVTT_HOST_KEY: "gm" })(["game", "ls", "--json"]);
  expectOk(r);
  expect(r.json!.slots[0]).toMatchObject({ id: "gm", role: "gm" });
});

test("a port another backend already holds is never mistaken for this world's server", async () => {
  // The squatter answers every path the way a live backend does, under someone else's pid: the
  // shape of another lane's world on the port `freePort` just released. Our child dies with
  // EADDRINUSE on it, and the harness has to retry on a fresh port rather than drive the squatter
  // (the `sidecar-load-flake-under-load` root cause: a foreign sidecarless world answered, and
  // sidecar proofs failed with `has no overlay action …:0`).
  const squatter = Bun.serve({
    port: 0,
    fetch: () => Response.json({ ok: true, service: "lancer-vtt-backend", pid: process.pid, participants: 0 }),
  });
  try {
    world = await ProofWorld.up({ firstPort: squatter.port, playerSlots: ["alice"] });
    expect(world.server).not.toBe(`ws://localhost:${squatter.port}`);
    const game = expectOk(await world.gm("game", "ls", "--json")).json!;
    expect(game.slots.map((s: { id: string }) => s.id)).toEqual(["gm", "alice"]);
  } finally {
    await squatter.stop(true);
  }
});

test("every proof file raises its own default timeout (see PROOF_TIMEOUT_MS)", async () => {
  const files = [...new Bun.Glob("*.test.ts").scanSync(import.meta.dir)];
  expect(files.length).toBeGreaterThan(1);
  const missing: string[] = [];
  for (const file of files) {
    const text = await Bun.file(join(import.meta.dir, file)).text();
    if (!text.includes("setDefaultTimeout(PROOF_TIMEOUT_MS);")) missing.push(file);
  }
  expect(missing).toEqual([]);
});
