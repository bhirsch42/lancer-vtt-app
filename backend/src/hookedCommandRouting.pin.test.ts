/**
 * **Every `HOOKED_COMMAND_TYPES` member is actually routed to the hooked path by the room.**
 *
 * `encounterRoomCore.ts`'s `handle` dispatches hooked commands through a hand-written ladder of
 * `if (command.type === "…") return this.applyHookedCommand(…)` arms, ending in a fallthrough
 * to the plain `applyCommand`. That shape is an **unenumerated blocklist**: adding a command to
 * `HOOKED_COMMAND_TYPES` and forgetting the ladder arm compiles cleanly, passes every existing
 * test, and silently skips whatever the referee does for that command — a PRE-apply gate, a
 * followup chain, or both.
 *
 * It is not hypothetical: `grant_ruling` was once classified hooked and gated at the referee
 * tier, `bun run typecheck` was green, the whole suite was green, and the command still reached
 * the plain apply — so the reserved-name gate never ran. Only a proof script caught it, one
 * tier above everything that could have caught it cheaply.
 *
 * This pin reads the ladder's own source rather than driving a room per command, because the
 * defect is a MISSING BRANCH and only the source shows the branch set. Comments are stripped
 * first: the ladder is heavily commented and several comments name command types, so an
 * unstripped search would find `"prepare"` in the prose above the `prepare` arm and pass for a
 * command whose arm had been deleted.
 */
import { describe, expect, test } from "bun:test";
import { HOOKED_COMMAND_TYPES } from "@lancer-vtt/rules";

// Reads the ladder's OWN module, not the `./encounterRoom.ts` facade that re-exports the room:
// this pin's whole method is searching the dispatch source, so it has to name the file that
// holds it. If the room class ever moves again, this path moves with it.
const SOURCE = await Bun.file(new URL("./encounterRoomCore.ts", import.meta.url)).text();

/** Strip `//` line comments and `/* *\/` block comments so a search sees code only. */
function stripComments(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");
}

const CODE = stripComments(SOURCE);

describe("the room routes every hooked command to the referee", () => {
  test("the comment stripper works — otherwise this whole file is vacuous", () => {
    expect(stripComments('// if (command.type === "ghost_command")')).not.toContain("ghost_command");
    expect(stripComments('/* if (command.type === "ghost_command") */')).not.toContain("ghost_command");
    expect(stripComments('if (command.type === "real_command")')).toContain("real_command");
  });

  test("the ladder is found at all — a renamed dispatch would make the assertions below vacuous", () => {
    expect(CODE).toContain("applyHookedCommand");
    // The set itself must be non-empty, or "every member is routed" is trivially true.
    expect(HOOKED_COMMAND_TYPES.size).toBeGreaterThan(0);
  });

  test.each([...HOOKED_COMMAND_TYPES])("%s has a dispatch arm in the room's ladder", (type) => {
    expect(CODE).toContain(`command.type === "${type}"`);
  });
});
