/**
 * The charset pin for the shared world-folder filename-stem guards. Mirrors `scenes.test.ts`'s
 * `"../escape"` rejection pin, one layer down: that test proves the *scene* path is walled
 * through the `WorldStore`; this one pins the rule both guards share, so the encounter-id half
 * gets the same explicit coverage as the scene half.
 *
 * This is the charset's unit floor, NOT the security proof. The proof that the socket
 * actually routes through this guard is `../encounterIdTraversal.integration.test.ts` —
 * a hand-crafted `encounter_join` over a real websocket, asserting on the filesystem.
 * A guard tested only here would prove the guard works and nothing about whether anyone
 * calls it.
 */
import { describe, expect, test } from "bun:test";
import { isSafeEncounterId, assertSafeEncounterId, isSafeSceneName } from "./safeNames";

/** Ids a legitimate client actually sends — the REST-minted UUID and the hand-picked shapes. */
const ACCEPTED = [
  "enc-1",
  "enc-action-taken-boost",
  "cli-it-1",
  "cp",
  "deploy",
  "fight-a",
  "0f8b1e2c-4a5d-4c3b-9e7f-1a2b3c4d5e6f", // crypto.randomUUID()
  "Encounter.2",
  "a",
  "with space",
  "a".repeat(100),
];

/** Every shape that must never become a path — traversal first, then the rest of the charset. */
const REJECTED: Array<[string, unknown]> = [
  ["the live exploit", "../../pwned-by-wire-frame-validation"],
  ["a single parent hop", "../evil"],
  ["a bare parent", ".."],
  ["a bare dot", "."],
  ["a nested path", "a/b"],
  ["an absolute path", "/etc/passwd"],
  ["a windows separator", "a\\b"],
  ["a leading dot (hidden file)", ".hidden"],
  ["a leading dash", "-leading"],
  ["the empty string", ""],
  ["over the length cap", "a".repeat(101)],
  ["a NUL byte", "enc\u0000id"],
  ["a newline", "enc\nid"],
  // The wire cases: `decode()` is a bare `JSON.parse` cast, so the declared `string` is a
  // claim the network never honoured. These must REJECT, never throw on `.length`.
  ["null off the wire", null],
  ["undefined off the wire", undefined],
  ["a number off the wire", 42],
  ["an object off the wire", { toString: () => "enc-1" }],
  ["an array off the wire", ["enc-1"]],
];

describe("safeNames — the world-folder filename-stem charset", () => {
  for (const id of ACCEPTED) {
    test(`accepts a legitimate encounter id: ${JSON.stringify(id).slice(0, 40)}`, () => {
      expect(isSafeEncounterId(id)).toBe(true);
      expect(() => assertSafeEncounterId(id)).not.toThrow();
    });
  }

  for (const [label, id] of REJECTED) {
    test(`rejects ${label}`, () => {
      expect(isSafeEncounterId(id)).toBe(false);
      expect(() => assertSafeEncounterId(id)).toThrow();
    });
  }

  test("both guards share one rule — a scene name and an encounter id agree on every case above", () => {
    for (const id of ACCEPTED) expect(isSafeSceneName(id)).toBe(true);
    for (const [, id] of REJECTED) expect(isSafeSceneName(id)).toBe(false);
  });

  test("the thrown message names the kind, so a caller can tell which gate refused", () => {
    expect(() => assertSafeEncounterId("../x")).toThrow(/encounter id/);
  });
});
