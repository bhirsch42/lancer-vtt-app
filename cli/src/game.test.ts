/**
 * I/O-free unit tests for the Game CLI's pure command construction
 * (`game-commands`). There is no local-authority file backing and no driver-side
 * password hashing — the CLI is a ws client of the authoritative server, which hashes
 * the room password server-side.
 * The reducer + every inverse are covered in
 * `packages/domain/src/game/reducer.test.ts`; the ws path is proven by
 * `backend/src/game-cli.integration.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import {
  CLI_ACTOR,
  defineSlot,
  removeSlot,
  setTableScene,
  setRoomPassword,
  setSlotRole,
  setSlotView,
} from "./game-commands";
import { parseArgs } from "./args";
import { runGame } from "./game-cli";

describe("game-commands construction", () => {
  test("defineSlot defaults actor=cli", () => {
    expect(defineSlot({ slotId: "s1", name: "Alice", role: "player" })).toEqual({
      type: "define_slot",
      actorId: CLI_ACTOR,
      slotId: "s1",
      name: "Alice",
      role: "player",
    });
  });
  test("setSlotRole / removeSlot / setRoomPassword / setSlotView", () => {
    expect(setSlotRole({ slotId: "s1", role: "gm" })).toEqual({
      type: "set_slot_role",
      actorId: "cli",
      slotId: "s1",
      role: "gm",
    });
    expect(removeSlot({ slotId: "s1" })).toEqual({ type: "remove_slot", actorId: "cli", slotId: "s1" });
    expect(setRoomPassword({ passwordHash: "h" })).toEqual({
      type: "set_room_password",
      actorId: "cli",
      passwordHash: "h",
    });
    expect(
      setSlotView({ slotId: "s1", viewState: { activeBanner: null } }),
    ).toEqual({
      type: "set_slot_view",
      actorId: "cli",
      slotId: "s1",
      viewState: { activeBanner: null },
    });
  });
  test("setTableScene builds set_table_scene for an encounter or narrative", () => {
    expect(setTableScene({ scene: { kind: "encounter", encounterId: "fight" } })).toEqual({
      type: "set_table_scene",
      actorId: "cli",
      scene: { kind: "encounter", encounterId: "fight" },
    });
    expect(setTableScene({ scene: { kind: "narrative" } })).toEqual({
      type: "set_table_scene",
      actorId: "cli",
      scene: { kind: "narrative" },
    });
  });
});

// player-credential Phase 2.1/2.4: `resolveCredential` runs before `WsGameDriver.connect`
// opens anything, so a malformed --as/--host-key combination is a usage error even
// against an unreachable server (no live backend needed for this test).
describe("runGame — a malformed --as/--host-key combination is a usage error, never a transport error", () => {
  test("--as and --host-key together -> EXIT.usage (2), before any connection is attempted", async () => {
    const code = await runGame(
      parseArgs(["game", "ls", "--as", "alice", "--host-key", "gm", "--server", "ws://localhost:1"]),
      true,
      {},
    );
    expect(code).toBe(2);
  });
});
