import { describe, expect, test } from "bun:test";
import { applyGame } from "./reducer";
import { emptyGame } from "./migrate";
import { GameHistory } from "./history";
import { GameRegistry } from "./registry";
import type { CapturedRoom, CapturedWorld, GameCommand } from "./commands";
import type { GameState, SavedRuling } from "./types";
import { emptyEncounter } from "../encounter/migrate";
import { emptyRoster } from "../migrate";
import { applyRoster } from "../reducer";
import { CommandError, unwrap, type Result } from "@lancer-vtt/shared";

/** A minimal but non-trivial captured room fixture — enough that a lossy inverse would show. */
function capturedRoomFixture(id = "fight"): CapturedRoom {
  return {
    state: { ...emptyEncounter(id, "The Fight", "2d-square"), mapRadius: 12 },
    log: [{ tier: "manual", actorId: "gm", kind: "set_hp", steps: [] }],
  };
}

/** A minimal but non-trivial captured world fixture — a real
 * pilot (via the roster reducer, not a hand-rolled fixture) + a real captured room. */
function capturedWorldFixture(): CapturedWorld {
  const roster = unwrap(
    applyRoster(emptyRoster(), { type: "create_pilot", actorId: "gm", pilotId: "p1", callsign: "RAVEN", name: "Ada", owner: "gm" }, {}),
  ).state;
  return { roster, rooms: { fight: capturedRoomFixture("fight") } };
}

const ACTOR = "gm";

/** Assert an `applyGame` result is an expected rejection (`ok: false`) — the
 * Result-channel form of `.toThrow(CommandError)`. */
function expectRejected<V>(r: Result<V, CommandError>): CommandError {
  expect(r.ok).toBe(false);
  if (r.ok) throw new Error("expected a rejection, got ok");
  expect(r.error).toBeInstanceOf(CommandError);
  return r.error;
}

/**
 * The core validation (the tracker's mandate): apply a command, then apply its
 * inverse, and assert the state round-trips back to exactly where it started. Run
 * for every command. Returns the post-apply state for further assertions.
 */
function roundTrip(state: GameState, command: GameCommand): GameState {
  const applied = unwrap(applyGame(state, command));
  const reverted = unwrap(applyGame(applied.state, applied.inverse));
  expect(reverted.state).toEqual(state);
  return applied.state;
}

describe("game reducer — apply → invert round-trips", () => {
  test("define_slot adds the slot and inverts back to empty", () => {
    const start = emptyGame();
    const after = roundTrip(start, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s1",
      name: "Alice",
      role: "player",
    });
    expect(after.slots.s1).toEqual({
      id: "s1",
      name: "Alice",
      role: "player",
      viewState: { activeBanner: null },
    });
  });

  test("set_slot_role flips the role and inverts to the prior role", () => {
    // A second gm slot ("s0") is defined first so the round-trip's inverse (demoting
    // s1 back to "player") doesn't trip the last-GM-slot guard below.
    let state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s0",
      name: "Other GM",
      role: "gm",
    })).state;
    state = unwrap(applyGame(state, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s1",
      name: "Alice",
      role: "player",
    })).state;
    const after = roundTrip(state, {
      type: "set_slot_role",
      actorId: ACTOR,
      slotId: "s1",
      role: "gm",
    });
    expect(after.slots.s1!.role).toBe("gm");
  });

  test("remove_slot deletes and inverts to the full slot (role + view preserved)", () => {
    // Build a slot that has a non-default role AND a non-default view-state, so a
    // lossy define_slot inverse would be visibly wrong. A second gm slot ("s0") is
    // defined first so removing "s1" doesn't trip the last-GM-slot guard below.
    let state = emptyGame();
    state = unwrap(applyGame(state, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s0",
      name: "Other GM",
      role: "gm",
    })).state;
    state = unwrap(applyGame(state, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s1",
      name: "Boss",
      role: "gm",
    })).state;
    state = unwrap(applyGame(state, {
      type: "set_slot_view",
      actorId: ACTOR,
      slotId: "s1",
      viewState: { activeBanner: { text: "Fight!" } },
    })).state;
    const after = roundTrip(state, { type: "remove_slot", actorId: ACTOR, slotId: "s1" });
    expect(after.slots.s1).toBeUndefined();
  });

  test("set_room_password sets the hash and inverts to the prior hash", () => {
    let state = emptyGame();
    expect(state.passwordHash).toBeNull();
    const after = roundTrip(state, {
      type: "set_room_password",
      actorId: ACTOR,
      passwordHash: "$argon2id$abc",
    });
    expect(after.passwordHash).toBe("$argon2id$abc");

    // And round-trip clearing a previously-set password back to null.
    roundTrip(after, { type: "set_room_password", actorId: ACTOR, passwordHash: null });
  });

  test("set_slot_view sets the view-state and inverts to the prior", () => {
    let state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s1",
      name: "Alice",
      role: "player",
    })).state;
    const after = roundTrip(state, {
      type: "set_slot_view",
      actorId: ACTOR,
      slotId: "s1",
      viewState: { activeBanner: { text: "hi", image: "u.png" } },
    });
    expect(after.slots.s1!.viewState.activeBanner).toEqual({ text: "hi", image: "u.png" });
  });

  test("set_table_scene switches narrative ⇄ encounter and inverts to the prior scene (website-shell 2.1)", () => {
    const start = emptyGame();
    expect(start.tableScene).toEqual({ kind: "narrative" });
    // Narrative → an encounter, and round-trip back to narrative.
    const after = roundTrip(start, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } });
    expect(after.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });
    // One encounter → another, and round-trip back to the first.
    const after2 = roundTrip(after, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight2" } });
    expect(after2.tableScene).toEqual({ kind: "encounter", encounterId: "fight2" });
    // Back to narrative, and round-trip back to "fight".
    expect(roundTrip(after, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "narrative" } }).tableScene).toEqual({ kind: "narrative" });
  });

  test("set_table_scene rejects a malformed scene (wire input is untrusted)", () => {
    const bad = [{ kind: "encounter", encounterId: "" }, { kind: "encounter" }, { kind: "combat", encounterId: "x" }, null];
    for (const scene of bad) {
      const res = applyGame(emptyGame(), { type: "set_table_scene", actorId: ACTOR, scene: scene as never });
      expect(res.ok).toBe(false);
    }
  });

  test("set_backdrop pins and clears a codex entry, inverting to the prior value (narrative-backdrop 1.1)", () => {
    const start = emptyGame();
    expect(start.backdrop).toBeNull();
    const pinned = roundTrip(start, { type: "set_backdrop", actorId: ACTOR, entryId: "verdigris" });
    expect(pinned.backdrop).toBe("verdigris");
    const swapped = roundTrip(pinned, { type: "set_backdrop", actorId: ACTOR, entryId: "aubade" });
    expect(swapped.backdrop).toBe("aubade");
    expect(roundTrip(pinned, { type: "set_backdrop", actorId: ACTOR, entryId: null }).backdrop).toBeNull();
  });

  test("set_backdrop rejects a blank entry id", () => {
    expect(applyGame(emptyGame(), { type: "set_backdrop", actorId: ACTOR, entryId: " " }).ok).toBe(false);
  });

  test("the backdrop stands across a table scene change and a world reset", () => {
    let state = unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: ACTOR, slotId: "gm", name: "GM", role: "gm" })).state;
    state = unwrap(applyGame(state, { type: "set_backdrop", actorId: ACTOR, entryId: "verdigris" })).state;
    state = unwrap(applyGame(state, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } })).state;
    state = unwrap(applyGame(state, { type: "reset_world", actorId: ACTOR, captured: { roster: emptyRoster(), rooms: {} } })).state;
    expect(state.backdrop).toBe("verdigris");
  });

  test("delete_room inverts to restore_room, preserving the captured room verbatim (live-world-reset Phase 1.2/1.3)", () => {
    const captured = capturedRoomFixture("fight");
    const start = emptyGame();
    // Not the active encounter: delete_room touches nothing but the captured payload
    // round-tripping through its inverse.
    const after = roundTrip(start, { type: "delete_room", actorId: ACTOR, encounterId: "fight", captured });
    expect(after).toEqual(start);
  });

  test("delete_room drops the table to narrative when its encounter was on the table, and restore_room puts it back", () => {
    const captured = capturedRoomFixture("fight");
    let state = emptyGame();
    state = unwrap(applyGame(state, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } })).state;
    expect(state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });

    const applied = unwrap(applyGame(state, { type: "delete_room", actorId: ACTOR, encounterId: "fight", captured }));
    expect(applied.state.tableScene).toEqual({ kind: "narrative" });
    expect(applied.inverse).toEqual({
      type: "restore_room",
      actorId: ACTOR,
      encounterId: "fight",
      captured,
      reactivate: true,
    });

    // Applying the inverse (restore_room) puts the encounter scene back to "fight" —
    // the full round-trip returns to the exact starting state.
    const reverted = unwrap(applyGame(applied.state, applied.inverse));
    expect(reverted.state).toEqual(state);
  });

  test("delete_room leaves the table scene untouched when it named a DIFFERENT room", () => {
    const captured = capturedRoomFixture("other");
    let state = emptyGame();
    state = unwrap(applyGame(state, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } })).state;
    const after = roundTrip(state, { type: "delete_room", actorId: ACTOR, encounterId: "other", captured });
    expect(after.tableScene).toEqual({ kind: "encounter", encounterId: "fight" }); // untouched throughout
  });

  test("delete_room ↔ restore_room ↔ delete_room round-trips without drifting the captured payload", () => {
    const captured = capturedRoomFixture("fight");
    const start = emptyGame();
    const deleted = unwrap(applyGame(start, { type: "delete_room", actorId: ACTOR, encounterId: "fight", captured }));
    const restored = unwrap(applyGame(deleted.state, deleted.inverse));
    // restored.inverse is delete_room again — same captured payload, byte-identical.
    expect(restored.inverse).toEqual({ type: "delete_room", actorId: ACTOR, encounterId: "fight", captured });
    const deletedAgain = unwrap(applyGame(restored.state, restored.inverse));
    expect(deletedAgain.state).toEqual(deleted.state);
    expect(deletedAgain.inverse).toEqual(deleted.inverse);
  });

  test("reset_world clears the roster/rooms-adjacent captured payload's slots (non-GM removed, GM preserved) and inverts back exactly (live-world-reset Phase 2)", () => {
    let state = emptyGame("g", "Table Talk");
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "gm", name: "GM", role: "gm" })).state;
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "alice", name: "Alice", role: "player" })).state;
    state = unwrap(applyGame(state, { type: "set_room_password", actorId: ACTOR, passwordHash: "$argon2id$abc" })).state;
    state = unwrap(applyGame(state, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } })).state;
    const captured = capturedWorldFixture();

    const after = roundTrip(state, { type: "reset_world", actorId: ACTOR, captured });
    expect(Object.keys(after.slots)).toEqual(["gm"]);
    expect(after.tableScene).toEqual({ kind: "narrative" });
    // Untouched by the reset — name/password/id survive (game name/password preserved).
    expect(after.name).toBe("Table Talk");
    expect(after.passwordHash).toBe("$argon2id$abc");
    expect(after.id).toBe("g");
  });

  test("reset_world's inverse carries the captured payload + the full pre-reset slot map/table scene", () => {
    let state = emptyGame();
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "gm", name: "GM", role: "gm" })).state;
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "alice", name: "Alice", role: "player" })).state;
    state = unwrap(applyGame(state, { type: "set_table_scene", actorId: ACTOR, scene: { kind: "encounter", encounterId: "fight" } })).state;
    const captured = capturedWorldFixture();

    const applied = unwrap(applyGame(state, { type: "reset_world", actorId: ACTOR, captured }));
    expect(applied.inverse).toEqual({
      type: "restore_world",
      actorId: ACTOR,
      captured,
      slots: state.slots,
      tableScene: { kind: "encounter", encounterId: "fight" },
    });
    const reverted = unwrap(applyGame(applied.state, applied.inverse));
    expect(reverted.state).toEqual(state);
  });

  test("reset_world ↔ restore_world ↔ reset_world round-trips without drifting the captured payload", () => {
    let state = emptyGame();
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "gm", name: "GM", role: "gm" })).state;
    state = unwrap(applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "alice", name: "Alice", role: "player" })).state;
    const captured = capturedWorldFixture();

    const reset = unwrap(applyGame(state, { type: "reset_world", actorId: ACTOR, captured }));
    const restored = unwrap(applyGame(reset.state, reset.inverse));
    expect(restored.state).toEqual(state);
    // restored.inverse is reset_world again — same captured payload, byte-identical.
    expect(restored.inverse).toEqual({ type: "reset_world", actorId: ACTOR, captured });
    const resetAgain = unwrap(applyGame(restored.state, restored.inverse));
    expect(resetAgain.state).toEqual(reset.state);
    expect(resetAgain.inverse).toEqual(reset.inverse);
  });

  test("restore_world (the reset_world inverse) splices the captured slot map back verbatim and inverts to reset_world", () => {
    // Unlike restore_room's inverse (delete_room, state-independent), reset_world's
    // effect depends on whatever slots are CURRENT when it's applied — so this is NOT a
    // full `roundTrip` back to an arbitrary base state (that only holds in the true
    // undo/redo lifecycle, where the redo always lands on the exact state the prior undo
    // produced). Assert restore_world's own apply + inverse shape directly instead.
    const captured = capturedWorldFixture();
    const slots = {
      gm: { id: "gm", name: "GM", role: "gm" as const, viewState: { activeBanner: null } },
      alice: { id: "alice", name: "Alice", role: "player" as const, viewState: { activeBanner: null } },
    };
    const applied = unwrap(
      applyGame(emptyGame(), { type: "restore_world", actorId: ACTOR, captured, slots, tableScene: { kind: "encounter", encounterId: "fight" } }),
    );
    expect(applied.state.slots).toEqual(slots);
    expect(applied.state.tableScene).toEqual({ kind: "encounter", encounterId: "fight" });
    expect(applied.inverse).toEqual({ type: "reset_world", actorId: ACTOR, captured });
  });

  test("restore_slot (the remove inverse) round-trips on its own", () => {
    const slot = {
      id: "s1",
      name: "Alice",
      role: "player" as const,
      viewState: { activeBanner: null },
    };
    roundTrip(emptyGame(), { type: "restore_slot", actorId: ACTOR, slot });
  });

  test("restore_room (the delete_room inverse) round-trips on its own, reactivate=false", () => {
    const captured = capturedRoomFixture("fight");
    roundTrip(emptyGame(), {
      type: "restore_room",
      actorId: ACTOR,
      encounterId: "fight",
      captured,
      reactivate: false,
    });
  });

  test("batch applies atomically and inverts as the reversed child inverses", () => {
    const start = emptyGame();
    const batch: GameCommand = {
      type: "batch",
      commands: [
        { type: "define_slot", actorId: ACTOR, slotId: "s1", name: "A", role: "player" },
        { type: "define_slot", actorId: ACTOR, slotId: "s2", name: "B", role: "player" },
        { type: "set_room_password", actorId: ACTOR, passwordHash: "h" },
      ],
    };
    const after = roundTrip(start, batch);
    expect(Object.keys(after.slots).sort()).toEqual(["s1", "s2"]);
    expect(after.passwordHash).toBe("h");
  });
});

describe("game reducer — rejections (CommandError, no state change)", () => {
  test("define_slot rejects a duplicate id", () => {
    const state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "s1",
      name: "A",
      role: "player",
    })).state;
    expectRejected(
      applyGame(state, { type: "define_slot", actorId: ACTOR, slotId: "s1", name: "B", role: "player" }),
    );
  });

  test("define_slot rejects an invalid role", () => {
    expectRejected(
      applyGame(emptyGame(), {
        type: "define_slot",
        actorId: ACTOR,
        slotId: "s1",
        name: "A",
        // @ts-expect-error — exercising the runtime guard with a bad role
        role: "spectator",
      }),
    );
  });

  test("set_slot_role / remove_slot / set_slot_view reject an unknown slot", () => {
    const state = emptyGame();
    expectRejected(
      applyGame(state, { type: "set_slot_role", actorId: ACTOR, slotId: "nope", role: "gm" }),
    );
    expectRejected(
      applyGame(state, { type: "remove_slot", actorId: ACTOR, slotId: "nope" }),
    );
    expectRejected(
      applyGame(state, {
        type: "set_slot_view",
        actorId: ACTOR,
        slotId: "nope",
        viewState: { activeBanner: null },
      }),
    );
  });

  test("remove_slot rejects removing the last GM slot (boot needs a GM credential)", () => {
    const state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm1",
      name: "Boss",
      role: "gm",
    })).state;
    const error = expectRejected(
      applyGame(state, { type: "remove_slot", actorId: ACTOR, slotId: "gm1" }),
    );
    expect(error.message).toMatch(/last GM slot/);
    // A player slot is never blocked by the guard, even as the sole slot.
    const playerState = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "p1",
      name: "Alice",
      role: "player",
    })).state;
    expect(applyGame(playerState, { type: "remove_slot", actorId: ACTOR, slotId: "p1" }).ok).toBe(true);
  });

  test("remove_slot allows removing a GM slot when a second GM slot remains", () => {
    let state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm1",
      name: "Boss",
      role: "gm",
    })).state;
    state = unwrap(applyGame(state, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm2",
      name: "Co-GM",
      role: "gm",
    })).state;
    const after = unwrap(applyGame(state, { type: "remove_slot", actorId: ACTOR, slotId: "gm1" }));
    expect(after.state.slots.gm1).toBeUndefined();
    expect(after.state.slots.gm2).toBeDefined();
  });

  test("set_slot_role rejects demoting the last GM slot (boot needs a GM credential — gm-slot-admin-ui)", () => {
    const state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm1",
      name: "Boss",
      role: "gm",
    })).state;
    const error = expectRejected(
      applyGame(state, { type: "set_slot_role", actorId: ACTOR, slotId: "gm1", role: "player" }),
    );
    expect(error.message).toMatch(/last GM slot/);
    // Setting the sole GM's role to "gm" again (a no-op relabel) stays legal — the
    // guard is about DEMOTING away from gm, not about touching the last gm slot at all.
    expect(
      applyGame(state, { type: "set_slot_role", actorId: ACTOR, slotId: "gm1", role: "gm" }).ok,
    ).toBe(true);
    // Promoting a player to gm is never blocked by the guard, even when it's the only slot.
    const playerState = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "p1",
      name: "Alice",
      role: "player",
    })).state;
    expect(
      applyGame(playerState, { type: "set_slot_role", actorId: ACTOR, slotId: "p1", role: "gm" }).ok,
    ).toBe(true);
  });

  test("set_slot_role allows demoting a GM slot when a second GM slot remains", () => {
    let state = unwrap(applyGame(emptyGame(), {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm1",
      name: "Boss",
      role: "gm",
    })).state;
    state = unwrap(applyGame(state, {
      type: "define_slot",
      actorId: ACTOR,
      slotId: "gm2",
      name: "Co-GM",
      role: "gm",
    })).state;
    const after = unwrap(applyGame(state, { type: "set_slot_role", actorId: ACTOR, slotId: "gm1", role: "player" }));
    expect(after.state.slots.gm1!.role).toBe("player");
    expect(after.state.slots.gm2!.role).toBe("gm");
  });

  test("reset_world rejects a GM-slot-less world (defensive: can't reset away the GM credential — live-world-reset Phase 2.4)", () => {
    // Unreachable on the live wire path (`game_reset_world` is GM-gated, and
    // `remove_slot`/`set_slot_role`'s own last-GM guards together mean a live GameState
    // never drops below one GM slot) — this proves the reducer wall exists for a
    // hand-corrupted/fixture state.
    const state = unwrap(
      applyGame(emptyGame(), { type: "define_slot", actorId: ACTOR, slotId: "p1", name: "Alice", role: "player" }),
    ).state;
    const captured = capturedWorldFixture();
    const error = expectRejected(applyGame(state, { type: "reset_world", actorId: ACTOR, captured }));
    expect(error.message).toMatch(/no GM slot/);
  });

  test("a rejected command leaves the input state untouched (pure no-op)", () => {
    const state = emptyGame();
    const before = structuredClone(state);
    try {
      unwrap(applyGame(state, { type: "remove_slot", actorId: ACTOR, slotId: "nope" }));
    } catch {
      /* expected */
    }
    expect(state).toEqual(before);
  });
});

describe("GameHistory — per-actor undo/redo", () => {
  test("apply records an inverse; undo reverses it; redo re-applies", () => {
    const h = new GameHistory(emptyGame());
    h.applyCommand({ type: "define_slot", actorId: ACTOR, slotId: "s1", name: "A", role: "player" }, ACTOR);
    expect(h.state.slots.s1).toBeDefined();
    expect(h.undoState(ACTOR).canUndo).toBe(true);
    expect(h.undoState(ACTOR).undoLabel).toBe("remove_slot");

    h.undo(ACTOR);
    expect(h.state.slots.s1).toBeUndefined();
    expect(h.undoState(ACTOR).canRedo).toBe(true);

    h.redo(ACTOR);
    expect(h.state.slots.s1).toBeDefined();
  });

  test("undo stacks are partitioned by actor", () => {
    const h = new GameHistory(emptyGame());
    h.applyCommand({ type: "define_slot", actorId: "gm", slotId: "s1", name: "A", role: "player" }, "gm");
    // A different actor has nothing to undo.
    expect(h.undoState("other").canUndo).toBe(false);
    expect(unwrap(h.undo("other"))).toEqual([]);
    // The original actor does.
    expect(h.undoState("gm").canUndo).toBe(true);
  });

  test("history snapshot round-trips through reconstruction", () => {
    const h = new GameHistory(emptyGame());
    h.applyCommand({ type: "define_slot", actorId: ACTOR, slotId: "s1", name: "A", role: "player" }, ACTOR);
    const snap = h.historySnapshot();
    const h2 = new GameHistory(structuredClone(h.state), snap);
    h2.undo(ACTOR);
    expect(h2.state.slots.s1).toBeUndefined();
  });
});

describe("GameRegistry — registry of one", () => {
  test("the() returns the single game; get() resolves only its id", () => {
    const reg = GameRegistry.empty("game", "My World");
    expect(reg.gameId).toBe("game");
    expect(reg.the().state.name).toBe("My World");
    expect(reg.get("game")).toBe(reg.the());
    expect(reg.get("other")).toBeUndefined();
  });

  test("fromState seeds the registry with an existing game", () => {
    const state = emptyGame("g7", "Loaded");
    const reg = GameRegistry.fromState(state);
    expect(reg.gameId).toBe("g7");
    expect(reg.the().state).toEqual(state);
  });
});

/**
 * The GM's **saved-ruling library** — `save_ruling` /
 * `delete_saved_ruling` and the single wholesale-snapshot inverse both share,
 * `restore_saved_rulings`.
 */
describe("saved rulings", () => {
  const entry = (id: string, over: Partial<SavedRuling> = {}): SavedRuling => ({
    id,
    label: `+1 Accuracy · ${id}`,
    status: `GM Ruling: ${id}`,
    defaultReason: "the position earns you this",
    ruling: { accuracy: 1 },
    ...over,
  });

  function saved(state: GameState): Record<string, SavedRuling> {
    return state.savedRulings;
  }

  test("a fresh game starts with an empty library", () => {
    expect(emptyGame().savedRulings).toEqual({});
  });

  test("save_ruling mints an entry keyed by its own id", () => {
    const next = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank") })).state;
    expect(saved(next)).toEqual({ flank: entry("flank") });
  });

  test("save_ruling on an EXISTING id overwrites — that IS the edit (D4, no separate edit command)", () => {
    const first = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank") })).state;
    const renamed = entry("flank", { label: "+1 Accuracy · flanking (renamed)" });
    const second = unwrap(applyGame(first, { type: "save_ruling", actorId: ACTOR, savedRuling: renamed })).state;
    expect(Object.keys(saved(second))).toEqual(["flank"]);
    expect(saved(second)["flank"]!.label).toBe("+1 Accuracy · flanking (renamed)");
  });

  test("save_ruling leaves sibling entries alone", () => {
    const one = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("a") })).state;
    const two = unwrap(applyGame(one, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("b") })).state;
    expect(Object.keys(saved(two)).sort()).toEqual(["a", "b"]);
  });

  test("save_ruling rejects an empty id, label, or status — a blank palette row is a broken one", () => {
    const g = emptyGame();
    expect(expectRejected(applyGame(g, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("", {}) })).message).toContain("non-empty id");
    expect(expectRejected(applyGame(g, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("x", { label: "  " }) })).message).toContain("non-empty label");
    expect(expectRejected(applyGame(g, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("x", { status: "" }) })).message).toContain("non-empty status");
  });

  test("delete_saved_ruling removes one entry", () => {
    const one = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("a") })).state;
    const two = unwrap(applyGame(one, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("b") })).state;
    const after = unwrap(applyGame(two, { type: "delete_saved_ruling", actorId: ACTOR, id: "a" })).state;
    expect(Object.keys(saved(after))).toEqual(["b"]);
  });

  test("delete_saved_ruling rejects an unknown id", () => {
    expect(expectRejected(applyGame(emptyGame(), { type: "delete_saved_ruling", actorId: ACTOR, id: "ghost" })).message).toContain("unknown saved ruling");
  });

  // ── inverses: one wholesale map snapshot for all three ─────────────────────────

  test("save_ruling's inverse is a wholesale restore that round-trips exactly", () => {
    const start = emptyGame();
    const r = unwrap(applyGame(start, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank") }));
    const back = unwrap(applyGame(r.state, r.inverse)).state;
    expect(back.savedRulings).toEqual(start.savedRulings);
  });

  test("an OVERWRITING save inverts back to the prior version, not to absent", () => {
    const first = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank") })).state;
    const r = unwrap(applyGame(first, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank", { label: "edited" }) }));
    const back = unwrap(applyGame(r.state, r.inverse)).state;
    expect(back.savedRulings["flank"]!.label).toBe("+1 Accuracy · flank");
  });

  test("delete_saved_ruling's inverse restores the deleted entry verbatim", () => {
    const one = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("a", { expiry: { kind: "turn", edge: "end", who: "target" } }) })).state;
    const r = unwrap(applyGame(one, { type: "delete_saved_ruling", actorId: ACTOR, id: "a" }));
    const back = unwrap(applyGame(r.state, r.inverse)).state;
    expect(back.savedRulings).toEqual(one.savedRulings);
  });

  /**
   * The point of the wholesale snapshot: the inverse names no facets, so it cannot
   * rot when `SavedRuling`/`RulingSpec` grows a field. Asserted with an entry carrying
   * every optional facet at once, so a per-field inverse would drop something here.
   */
  test("the snapshot inverse carries every facet, including the optional ones", () => {
    const rich = entry("rich", {
      ruling: { accuracy: -1, extraDamage: { dice: { count: 2, sides: 6 }, amount: 3 }, verb: "skirmish", consumeOnAttack: true },
      expiry: { kind: "turn", edge: "end", who: "target" },
    });
    const one = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: rich })).state;
    const r = unwrap(applyGame(one, { type: "delete_saved_ruling", actorId: ACTOR, id: "rich" }));
    expect(unwrap(applyGame(r.state, r.inverse)).state.savedRulings["rich"]).toEqual(rich);
  });

  test("restore_saved_rulings inverts to another restore — undo/redo round-trips both directions", () => {
    const one = unwrap(applyGame(emptyGame(), { type: "save_ruling", actorId: ACTOR, savedRuling: entry("a") })).state;
    const r = unwrap(applyGame(one, { type: "restore_saved_rulings", actorId: ACTOR, savedRulings: {} }));
    expect(r.inverse.type).toBe("restore_saved_rulings");
    const back = unwrap(applyGame(r.state, r.inverse)).state;
    expect(back.savedRulings).toEqual(one.savedRulings);
  });

  test("undo then redo through GameHistory lands back on the saved library", () => {
    const h = new GameHistory(emptyGame());
    h.applyCommand({ type: "save_ruling", actorId: ACTOR, savedRuling: entry("flank") }, ACTOR);
    expect(Object.keys(h.state.savedRulings)).toEqual(["flank"]);
    h.undo(ACTOR);
    expect(h.state.savedRulings).toEqual({});
    h.redo(ACTOR);
    expect(h.state.savedRulings["flank"]).toEqual(entry("flank"));
  });

  test("saving does not disturb the rest of the Game (slots, password, active fight)", () => {
    const withSlot = unwrap(applyGame(emptyGame(), { type: "define_slot", actorId: ACTOR, slotId: "gm", name: "GM", role: "gm" })).state;
    const after = unwrap(applyGame(withSlot, { type: "save_ruling", actorId: ACTOR, savedRuling: entry("a") })).state;
    expect(after.slots).toEqual(withSlot.slots);
    expect(after.passwordHash).toBe(withSlot.passwordHash);
    expect(after.tableScene).toEqual(withSlot.tableScene);
  });
});

