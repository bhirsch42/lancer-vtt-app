import { describe, expect, test } from "bun:test";
import { projectGame } from "./project";
import { emptyGame } from "./migrate";
import type { GameState } from "./types";

/**
 * The key-roster pin.
 *
 * This is TWO separate pins, one per direction, and neither alone is sufficient:
 *
 * 1. **Runtime (the `describe` block below):** asserts the exact key set of
 *    `projectGame(...)`'s OUTPUT against a literal list. This catches a later "fix"
 *    that spreads `...state` back into the projection (a denylist regression) —
 *    the output would grow keys this list doesn't expect. It does **not** catch a
 *    field added to `GameState`'s INPUT: `projectGame` builds its return value
 *    field-by-field, so a new `GameState` field that nobody wires in changes nothing
 *    about the output shape, and this runtime test stays green whether or not that
 *    field should have been exposed.
 * 2. **Compile-time (`GameStateKeysArePinned` below):** pins `keyof GameState`
 *    against a literal list. Adding ANY field to `GameState` — required or
 *    optional — grows `keyof GameState` past `KnownGameStateKeys`, which resolves
 *    the conditional type to `never` and fails `bun run typecheck` (never `bun
 *    test` — a type-only check has no runtime manifestation) until someone updates
 *    the list here, which forces a conscious look at whether `project.ts` should
 *    wire the new field into `PublicGameState`.
 *
 * Together they guard both directions: the compile-time pin catches an unwired new
 * `GameState` field, the runtime pin catches an over-wired projection output.
 */
type KnownGameStateKeys =
  | "schemaVersion"
  | "id"
  | "name"
  | "slots"
  | "passwordHash"
  | "tableScene"
  | "savedRulings"
  | "backdrop";
type GameStateKeysArePinned = keyof GameState extends KnownGameStateKeys ? true : never;
const _gameStateKeyPin: GameStateKeysArePinned = true;

describe("projectGame", () => {
  test("the projected key set is exactly the allowlist — no more, no less", () => {
    const state: GameState = { ...emptyGame(), passwordHash: "argon2id$fixture" };
    const projected = projectGame(state);
    expect(Object.keys(projected).sort()).toEqual(
      ["schemaVersion", "id", "name", "slots", "tableScene", "savedRulings", "backdrop", "passwordSet"].sort(),
    );
  });

  /**
   * The classification, asserted at runtime rather than left to the compile pin alone:
   * `savedRulings` is projected to EVERY client, GM and player alike. The compile pin
   * above only forces *a* decision when a `GameState` field lands; this test pins
   * *which* decision was made, so a later "hide it from players" change has to delete an
   * assertion that names its own reasoning rather than quietly adding a role branch. See
   * `PublicGameState`'s docstring.
   */
  test("savedRulings is projected unconditionally — the projection stays role-blind (D1)", () => {
    const entry = {
      id: "r1",
      label: "+1 Accuracy · flanking",
      status: "GM Ruling: Flank",
      defaultReason: "you flanked them",
      ruling: { accuracy: 1 },
    };
    const state: GameState = { ...emptyGame(), savedRulings: { r1: entry } };
    // `projectGame` takes no role/viewer argument at all — the absence of that
    // parameter is the structural half of the guarantee; this is the value half.
    expect(projectGame(state).savedRulings).toEqual({ r1: entry });
  });

  test("an empty library projects as an empty map, not undefined", () => {
    expect(projectGame(emptyGame()).savedRulings).toEqual({});
  });

  test("passwordHash never appears as a key on the projected output", () => {
    const state: GameState = { ...emptyGame(), passwordHash: "argon2id$fixture" };
    const projected = projectGame(state);
    expect(Object.keys(projected)).not.toContain("passwordHash");
  });

  test("passwordSet is true when a hash is set", () => {
    const state: GameState = { ...emptyGame(), passwordHash: "argon2id$fixture" };
    expect(projectGame(state).passwordSet).toBe(true);
  });

  test("passwordSet is false when the password is null", () => {
    const state: GameState = { ...emptyGame(), passwordHash: null };
    expect(projectGame(state).passwordSet).toBe(false);
  });

  test("carries through the other allowlisted fields unchanged", () => {
    const state: GameState = {
      ...emptyGame("g1", "Table One"),
      tableScene: { kind: "encounter", encounterId: "enc-1" },
    };
    const projected = projectGame(state);
    expect(projected.schemaVersion).toBe(state.schemaVersion);
    expect(projected.id).toBe("g1");
    expect(projected.name).toBe("Table One");
    expect(projected.slots).toBe(state.slots);
    expect(projected.tableScene).toEqual({ kind: "encounter", encounterId: "enc-1" });
  });
});
