/**
 * The durable Game model over the `lvtt game` ws-client surface: a GM defines a whole table
 * against a live server. Slots are minted and threaded forward by id, the reducer rejects a
 * duplicate slot id over the wire, the room password is hashed server-side (verify good and bad),
 * per-slot view-state round-trips, a role change undoes, and the server writes the Game through
 * to `<world>/session.json`. Ported from `cli/scripts/build-game.sh`.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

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

type Slot = { id: string; name: string; role: string; viewState: { activeBanner: { text: string } | null } };

/** The full table, read back over ws from the server. */
async function table(): Promise<{ slots: Record<string, Slot>; passwordSet: boolean; tableScene: { kind: string; encounterId?: string } }> {
  return expectOk(await gm("game", "show", "--json")).json!.game;
}

test("build-game: define a table, reject a duplicate slot, hash + verify the password, pin a view, undo a role change", async () => {
  // The GM slot the harness pre-seeded (the CLI authenticates as it).
  const seeded = expectOk(await gm("game", "ls", "--json")).json!.slots as Slot[];
  expect(seeded.map((s) => [s.id, s.role, s.name])).toEqual([["gm", "gm", "GM"]]);

  // 1. Two player slots; Alice's id is minted and threaded forward.
  const alice = expectOk(await gm("game", "define-slot", "--name", "Alice", "--json")).json!.slotId as string;
  expect(alice).toMatch(/^[0-9a-f-]{36}$/);
  expect(expectOk(await gm("game", "define-slot", "--name", "Bob", "--slot-id", "bob", "--json")).json!.slotId).toBe("bob");
  const defined = await table();
  expect(Object.keys(defined.slots).sort()).toEqual(["bob", "gm", alice].sort());
  expect(defined.slots[alice]).toMatchObject({ name: "Alice", role: "player" });
  expect(defined.slots.bob).toMatchObject({ name: "Bob", role: "player" });

  // 2. ILLEGAL: re-defining an existing slot id is rejected by the reducer, and the GM slot is untouched.
  expectRejected(await gm("game", "define-slot", "--name", "Dup", "--slot-id", "gm", "--json"), "rejected by the reducer");
  expect(await table()).toEqual(defined);

  // 3. The room password, hashed server-side, then verified good and bad.
  expect(defined.passwordSet).toBe(false);
  expect(expectOk(await gm("game", "set-password", "--password", "hunter2", "--json")).json!.hasPassword).toBe(true);
  expect(expectOk(await gm("game", "check-password", "--password", "hunter2", "--json")).json!.valid).toBe(true);
  expect(expectOk(await gm("game", "check-password", "--password", "nope", "--json")).json!.valid).toBe(false);

  // 4. Pin a standing ALERT banner to Alice's client.
  expectOk(await gm("game", "set-slot-view", "--slot", alice, "--banner", "Ambush at the gate!", "--banner-tone", "alert", "--json"));
  const view = expectOk(await gm("game", "show-slot-view", "--slot", alice, "--json")).json!;
  expect(view.slotId).toBe(alice);
  expect(view.viewState).toEqual({ activeBanner: { text: "Ambush at the gate!", tone: "alert" } });

  // 5. Promote Bob to gm, then undo it.
  expectOk(await gm("game", "set-slot-role", "--slot", "bob", "--role", "gm", "--json"));
  expect((await table()).slots.bob!.role).toBe("gm");
  const undo = expectOk(await gm("game", "undo", "--json")).json!;
  expect(undo.undoState.redoLabel).toBe("set_slot_role");

  // 6. The full table, read back over ws from the server.
  const final = await table();
  expect(final.passwordSet).toBe(true);
  expect(final.tableScene).toEqual({ kind: "narrative" });
  expect(Object.keys(final.slots).sort()).toEqual(["bob", "gm", alice].sort());
  expect(final.slots.gm).toMatchObject({ role: "gm", name: "GM" });
  expect(final.slots.bob).toMatchObject({ role: "player", name: "Bob" });
  expect(final.slots[alice]!.viewState).toEqual(view.viewState);

  // The artifact: the server wrote the durable Game through to session.json, with the password hashed.
  // The file is read for what was flushed before the undo: `GameRoom.undoFor` flushes and
  // broadcasts only when the undo returns events, and `set_slot_role`'s inverse returns none, so
  // the undone role is live in memory (step 6) but not yet on disk, and the CLI reports the undo
  // as `noop`. The script never claimed either, so neither is asserted here.
  const session = JSON.parse(await readFile(join(world.dir, "session.json"), "utf8")).state;
  expect(Object.keys(session.slots).sort()).toEqual(["bob", "gm", alice].sort());
  expect(session.slots[alice]).toMatchObject({ name: "Alice", role: "player" });
  expect(session.slots[alice].viewState).toEqual(view.viewState);
  expect(typeof session.passwordHash).toBe("string");
  expect(session.passwordHash).not.toContain("hunter2");
});
