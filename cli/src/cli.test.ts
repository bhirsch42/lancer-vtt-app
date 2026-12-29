/**
 * Unit tests for the CLI's pure logic: selector parsing/resolution, command
 * construction, argv parsing, and active-game URL resolution — everything that's a
 * deterministic function of its inputs. The websocket driver is covered by the
 * integration tests instead.
 */
import { describe, expect, test } from "bun:test";
import type { PresenceState } from "@lancer-vtt/shared";
import { parseArgs, optionValue, optionValues, hasFlag } from "./args";
import { setName, setNameForTargets } from "./commands";
import { resolve, specFromFlags, SelectorError } from "./selectors";
import { resolveUrl, DEFAULT_URL } from "./session";

const state: PresenceState = {
  participants: [
    { id: "1", name: "Pilot-1" },
    { id: "2", name: "Rainmaker" },
    { id: "3", name: "pilot-3" },
  ],
};

describe("selectors — specFromFlags", () => {
  test("--all", () => {
    expect(specFromFlags({ all: true })).toEqual({ kind: "all" });
  });
  test("--id (repeatable)", () => {
    expect(specFromFlags({ id: ["1", "3"] })).toEqual({ kind: "id", ids: ["1", "3"] });
  });
  test("--name", () => {
    expect(specFromFlags({ name: "pilot" })).toEqual({ kind: "name", query: "pilot" });
  });
  test("no selector → error", () => {
    expect(() => specFromFlags({})).toThrow(SelectorError);
  });
  test("more than one selector → error", () => {
    expect(() => specFromFlags({ all: true, name: "x" })).toThrow(SelectorError);
  });
});

describe("selectors — resolve", () => {
  test("--all returns every id in order", () => {
    expect(resolve({ kind: "all" }, state)).toEqual(["1", "2", "3"]);
  });
  test("--all on empty session throws", () => {
    expect(() => resolve({ kind: "all" }, { participants: [] })).toThrow(SelectorError);
  });
  test("--id preserves participant order and dedupes", () => {
    expect(resolve({ kind: "id", ids: ["3", "1", "1"] }, state)).toEqual(["1", "3"]);
  });
  test("--id with unknown id throws", () => {
    expect(() => resolve({ kind: "id", ids: ["1", "99"] }, state)).toThrow(/99/);
  });
  test("--name matches case-insensitively (substring)", () => {
    // "pilot" matches Pilot-1 and pilot-3.
    expect(resolve({ kind: "name", query: "pilot" }, state)).toEqual(["1", "3"]);
  });
  test("--name no match throws", () => {
    expect(() => resolve({ kind: "name", query: "zzz" }, state)).toThrow(SelectorError);
  });
});

describe("commands", () => {
  test("setName builds a set_name command", () => {
    expect(setName("3", "Boss")).toEqual({ type: "set_name", actorId: "3", name: "Boss" });
  });
  test("single target → plain set_name", () => {
    expect(setNameForTargets(["2"], "X")).toEqual({ type: "set_name", actorId: "2", name: "X" });
  });
  test("many targets → one batch of set_name", () => {
    expect(setNameForTargets(["1", "2"], "X")).toEqual({
      type: "batch",
      commands: [
        { type: "set_name", actorId: "1", name: "X" },
        { type: "set_name", actorId: "2", name: "X" },
      ],
    });
  });
  test("empty targets → error (caller bug)", () => {
    expect(() => setNameForTargets([], "X")).toThrow();
  });
});

describe("args", () => {
  test("positionals and boolean flags", () => {
    const p = parseArgs(["set-name", "--all", "--json"]);
    expect(p.positionals).toEqual(["set-name"]);
    expect(hasFlag(p, "all")).toBe(true);
    expect(hasFlag(p, "json")).toBe(true);
  });
  test("--key value and --key=value", () => {
    const p = parseArgs(["--name-to", "Boss", "--url=ws://x:1/ws"]);
    expect(optionValue(p, "name-to")).toBe("Boss");
    expect(optionValue(p, "url")).toBe("ws://x:1/ws");
  });
  test("repeated --id collects", () => {
    const p = parseArgs(["--id", "1", "--id", "3"]);
    expect(optionValues(p, "id")).toEqual(["1", "3"]);
  });
  test("boolean flag does not swallow following positional", () => {
    const p = parseArgs(["--json", "ls"]);
    expect(p.positionals).toEqual(["ls"]);
    expect(hasFlag(p, "json")).toBe(true);
  });
  test("-h alias", () => {
    expect(hasFlag(parseArgs(["ls", "-h"]), "h")).toBe(true);
  });
});

describe("resolveUrl (active game)", () => {
  test("flag wins over env and default", () => {
    expect(resolveUrl("ws://flag:1/ws", { LVTT_URL: "ws://env:2/ws" })).toBe("ws://flag:1/ws");
  });
  test("env used when no flag", () => {
    expect(resolveUrl(undefined, { LVTT_URL: "ws://env:2/ws" })).toBe("ws://env:2/ws");
  });
  test("default when neither", () => {
    expect(resolveUrl(undefined, {})).toBe(DEFAULT_URL);
  });
  test("appends WS_PATH when URL has no path", () => {
    expect(resolveUrl("ws://host:3001", {})).toBe("ws://host:3001/ws");
  });
  test("keeps an explicit path", () => {
    expect(resolveUrl("ws://host:3001/custom", {})).toBe("ws://host:3001/custom");
  });
});
