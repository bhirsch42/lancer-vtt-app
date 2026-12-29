/**
 * CLI help drift-test: every verb a subsystem dispatches must be
 * documented in that subsystem's `--help` text.
 *
 * Each `lvtt <subsystem>` family has a `*_VERBS` dispatch table (the map the
 * router keys on) and a `*_HELP` string (the `VERBS` section a user reads). They
 * drift independently: add a verb to the table, forget the help line, and the
 * command works but is undiscoverable. This asserts `Object.keys(VERBS) ⊆ HELP`
 * for every family — a cheap structural guard that makes the help the contract.
 *
 * It is intentionally one-directional (⊆, not ==): the help may legitimately
 * mention more than the dispatch keys (option flags, `--help` itself, exit codes).
 * The drift that bites is a *dispatchable* verb with no doc, and that's what this
 * catches.
 */
import { describe, expect, test } from "bun:test";
import {
  ROSTER_HELP,
  GAME_HELP,
  CODEX_HELP,
  CHAT_HELP,
  ENCOUNTER_HELP,
  OVERLAY_HELP,
  DIRECTIVE_HELP,
} from "./help";
import { ROSTER_VERBS } from "./roster-cli";
import { GAME_VERBS } from "./game-cli";
import { CODEX_VERBS } from "./codex-cli";
import { ENCOUNTER_VERBS } from "./encounter-cli";
import { OVERLAY_VERBS } from "./overlay-cli";
import { DIRECTIVE_VERBS } from "./directive-cli";
// `world`'s help is colocated with its verbs (the `errors-cli` shape), not in `help.ts`.
import { WORLD_VERBS, WORLD_HELP } from "./world-cli";

const families: ReadonlyArray<{ name: string; verbs: Record<string, unknown>; help: string }> = [
  { name: "roster", verbs: ROSTER_VERBS, help: ROSTER_HELP },
  { name: "game", verbs: GAME_VERBS, help: GAME_HELP },
  { name: "codex", verbs: CODEX_VERBS, help: CODEX_HELP },
  { name: "encounter", verbs: ENCOUNTER_VERBS, help: ENCOUNTER_HELP },
  { name: "overlay", verbs: OVERLAY_VERBS, help: OVERLAY_HELP },
  { name: "directive", verbs: DIRECTIVE_VERBS, help: DIRECTIVE_HELP },
  { name: "world", verbs: WORLD_VERBS, help: WORLD_HELP },
];

describe("CLI help drift — every dispatched verb is documented", () => {
  for (const { name, verbs, help } of families) {
    test(`${name}: Object.keys(VERBS) ⊆ ${name.toUpperCase()}_HELP`, () => {
      const undocumented = Object.keys(verbs).filter((verb) => !help.includes(verb));
      expect(undocumented).toEqual([]);
    });
  }
});

/**
 * Pins the player-credential flag/env text (`lvtt-player-credential` Phase 2.4) — every
 * family that accepts the resolved credential documents `--as`/`LVTT_AS`, and the two
 * GM-only families (`game`/`directive`) say plainly that a player credential is refused.
 * A bare grep-in-help check like the drift test above is enough here: this is prose
 * accuracy, not a structural contract.
 */
describe("CLI help — the credential ladder (player-credential D1-D4) is documented", () => {
  test("roster/game/chat/encounter all document --as and LVTT_AS", () => {
    for (const help of [ROSTER_HELP, GAME_HELP, CHAT_HELP, ENCOUNTER_HELP]) {
      expect(help.includes("--as <slotId>")).toBe(true);
      expect(help.includes("LVTT_AS")).toBe(true);
      expect(help.includes("--password")).toBe(true);
      expect(help.includes("LVTT_PASSWORD")).toBe(true);
    }
  });

  test("directive documents the same ladder", () => {
    expect(DIRECTIVE_HELP.includes("--as <slotId>")).toBe(true);
    expect(DIRECTIVE_HELP.includes("LVTT_AS")).toBe(true);
  });

  test("game and directive say a non-GM credential is refused; roster and chat do not claim a GM-only gate", () => {
    expect(GAME_HELP).toMatch(/REFUSED/);
    expect(DIRECTIVE_HELP).toMatch(/REFUSED/);
    // Roster/chat accept a player credential outright — they must not carry the same
    // "REFUSED"/GM-only framing game/directive do (D5's asymmetry, made visible in --help).
    expect(ROSTER_HELP).not.toMatch(/REFUSED/);
    expect(CHAT_HELP).not.toMatch(/REFUSED/);
  });

  test("no family still advertises the old GM-only-host-key sentence", () => {
    for (const help of [ROSTER_HELP, GAME_HELP, CHAT_HELP, DIRECTIVE_HELP]) {
      expect(help).not.toMatch(/GM auth uses the host key/);
    }
  });
});

/**
 * The grant/revoke verbs' own help lines (`unit-control-assignment` G.1.6, `decisions/0179`).
 *
 * **Why this exists on top of the drift test above:** that test is a SUBSTRING check
 * (`help.includes(verb)`), and both of these verb names already occur inside `ENCOUNTER_HELP`
 * for unrelated reasons — `grant` inside the `grant-action`/`grant-move` lines, `revoke`
 * inside `set-controller`'s "grant/revoke CO-DRIVERS" prose. So the drift test is GREEN for
 * these two verbs with their help lines entirely deleted: it is a witness that cannot fail,
 * exactly the hollow-positive shape `CLAUDE.md`'s e2e section warns about. Measured, not
 * assumed — deleting the whole block left the drift test at 11 pass / 0 fail.
 *
 * This pins the thing that actually matters: each verb has its OWN usage line, at the start
 * of a line, naming the required `--slot` and the two `-only` flags. It fails the moment the
 * block is dropped or the flag names drift away from what the verb parses.
 */
describe("CLI help — the grant/revoke usage lines (unit-control-assignment G.1.6)", () => {
  test("grant and revoke each carry their own usage line with --slot and both -only flags", () => {
    expect(ENCOUNTER_HELP).toMatch(/^ {2}grant\s+<combatant> --slot <id> \[--control-only \| --view-only\]$/m);
    expect(ENCOUNTER_HELP).toMatch(/^ {2}revoke\s+<combatant> --slot <id> \[--control-only \| --view-only\]$/m);
  });

  test("the help says plainly that these never touch the owner of record or the side", () => {
    // The one thing a GM most needs to know before typing it: this is NOT set-controller.
    expect(ENCOUNTER_HELP).toMatch(/NEVER touch the owner of record or the side/);
  });
});

/**
 * `add --npc`'s born-owner flags (`unit-control-assignment` Phase E). Line-anchored for the same
 * reason as the grant/revoke block above: `--slot`, `--gm` and `--side` already occur in
 * `set-controller`'s line, so a substring check would stay green with this line deleted.
 */
describe("CLI help — add --npc's born-owner usage line (unit-control-assignment Phase E)", () => {
  test("the add --npc usage continues onto its own [--slot <id> | --gm] [--side pc|npc] line", () => {
    expect(ENCOUNTER_HELP).toMatch(/^ {2}add {2}--npc <ref> .*\n {7}\[--slot <id> \| --gm\] \[--side pc\|npc\]$/m);
  });
});
