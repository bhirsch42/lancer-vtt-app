import { describe, expect, test } from "bun:test";
import { hasFlag, optionValue, optionValues, parseArgs } from "./args";

/**
 * Negative-coordinate arg parsing.
 *
 * `lvtt encounter move --combatant X --to -1,0` was reported to "hang the CLI
 * indefinitely", with the leading hypothesis that the parser mistook the negative
 * cell key `-1,0` for a flag and left the command waiting on a value that never
 * came. That hypothesis is FALSE — the real hang was the ws settle loop waiting on
 * a rejected off-map command with no relayed reason (see the off-map rejection-relay
 * test in `encounter.test.ts`).
 *
 * These pins nail the parser half of the class down so the false hypothesis can't
 * quietly become true: a `--key value` option whose value has a *single* leading
 * `-` (every negative cell key: `-1,0`, `-1,-1`, …) is consumed as the value, never
 * treated as a flag. Only a `--`-prefixed token is a flag/option key, so this holds
 * uniformly for every coordinate-taking verb — they all funnel through the same
 * `--to` / `--toward` / `--site` / `--from` option shape on this one parser.
 */
describe("parseArgs — negative coordinate values", () => {
  test("`--to -1,0` captures the negative cell as the option value (not a flag)", () => {
    const p = parseArgs(["encounter", "move", "--combatant", "X", "--to", "-1,0"]);
    expect(p.positionals).toEqual(["encounter", "move"]);
    expect(optionValue(p, "to")).toBe("-1,0");
    expect(optionValue(p, "combatant")).toBe("X");
    // `to` must NOT have degraded into a bare boolean flag.
    expect(hasFlag(p, "to")).toBe(false);
  });

  test("both axes negative (`-1,-1`) and larger magnitudes parse whole", () => {
    expect(optionValue(parseArgs(["--to", "-1,-1"]), "to")).toBe("-1,-1");
    expect(optionValue(parseArgs(["--to", "-12,-3"]), "to")).toBe("-12,-3");
    expect(optionValue(parseArgs(["--to", "-2,5"]), "to")).toBe("-2,5");
  });

  test("the whole coordinate-verb class shares the shape: --toward / --site / --from take negatives too", () => {
    const p = parseArgs(["encounter", "activate", "u1", "--toward", "-3,1", "--site", "-1,-2"]);
    expect(optionValue(p, "toward")).toBe("-3,1");
    expect(optionValue(p, "site")).toBe("-1,-2");
    const los = parseArgs(["encounter", "los", "--from", "-1,0", "--to", "-2,0"]);
    expect(optionValue(los, "from")).toBe("-1,0");
    expect(optionValue(los, "to")).toBe("-2,0");
  });

  test("argument order is irrelevant — a trailing negative value still binds to its key", () => {
    const p = parseArgs(["encounter", "move", "--to", "-1,0", "--combatant", "X"]);
    expect(optionValue(p, "to")).toBe("-1,0");
    expect(optionValue(p, "combatant")).toBe("X");
  });

  test("a negative value as the FINAL token (no trailing args) still binds, doesn't hang the accessor", () => {
    const p = parseArgs(["encounter", "move", "--combatant", "X", "--to", "-1,0"]);
    // The value is present and readable — nothing is left "waiting".
    expect(optionValues(p, "to")).toEqual(["-1,0"]);
  });

  test("a `--to=-1,0` form is parsed identically", () => {
    expect(optionValue(parseArgs(["--to=-1,0"]), "to")).toBe("-1,0");
  });

  test("a bare negative positional stays a positional (never swallowed as a flag/value)", () => {
    const p = parseArgs(["encounter", "foo", "-1,0"]);
    expect(p.positionals).toEqual(["encounter", "foo", "-1,0"]);
    expect(p.options.size).toBe(0);
    expect(p.flags.size).toBe(0);
  });

  test("a real `--`-flag after a negative value is still recognized as a flag", () => {
    const p = parseArgs(["encounter", "move", "--to", "-1,0", "--json"]);
    expect(optionValue(p, "to")).toBe("-1,0");
    expect(hasFlag(p, "json")).toBe(true);
  });
});
