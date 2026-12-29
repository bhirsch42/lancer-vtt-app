/**
 * **No cost is built outside settlement** (`event-engine-costs` 7.1, D1–D4). Every cost the rules
 * engine charges is a loop cost event, settled once and grounded in `events/gameEvents.ts`
 * (`settleEvents`, `economyCommands`, `reactionSpendCommands`, `consumeStatusCommands`). This pin
 * is a source grep over the rules package's production code for the literals a cost grounds into:
 *   - the economy commands: `type: "spend_action"`, `"spend_reaction"`, `"spend_action_use"`;
 *   - the charge and discharge steps: `op: "affordance_use_set"`, `op: "discharge_set"`;
 *   - a cap counter step: `op: "resource_delta"` keyed by `resourceCapKey(` or `consume_cap`.
 * A hit outside `encounter/events/` fails, unless {@link ALLOWED} names its file and reason.
 *
 * Out of scope by construction: the domain reducer, which defines the commands and steps and their
 * inverses; the CLI's manual-tier command builders, where the GM is the authority; test files and
 * `*.fixtures.ts` data. Static source-grep, in the style of `firedTriggerPoints.pin.test.ts`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

const RULES_SRC = join(import.meta.dir, "..", "..");
const SETTLEMENT_DIR = join("encounter", "events");

const COST_LITERALS: RegExp[] = [
  /type: "spend_(?:action|reaction|action_use)"/,
  /op: "affordance_use_set"/,
  /op: "discharge_set"/,
  /op: "resource_delta"[^}\n]*(?:resourceCapKey\(|consume_cap)/,
];

/** Files that build one of these literals for a reason that is not a cost, each with that reason. */
const ALLOWED: Record<string, string> = {
  [join("encounter", "recharge.ts")]: "a start-of-turn recharge sets discharged: false: a refill, not a spend",
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name) && !name.endsWith(".fixtures.ts") ? [path] : [];
  });
}

/** Each production file outside settlement that carries a cost literal, with its first match. */
function costBuilders(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const path of sources(RULES_SRC)) {
    const rel = relative(RULES_SRC, path);
    if (rel.startsWith(SETTLEMENT_DIR)) continue;
    const text = readFileSync(path, "utf8");
    for (const re of COST_LITERALS) {
      const m = text.match(re);
      if (m) {
        out[rel] = m[0];
        break;
      }
    }
  }
  return out;
}

describe("no cost step or spend command is built outside settlement (event-engine-costs 7.1)", () => {
  test("the only builders outside encounter/events/ are the allowed non-costs", () => {
    expect(Object.keys(costBuilders()).sort()).toEqual(Object.keys(ALLOWED).sort());
  });

  test("the grep sees settlement's own builders, so it is not vacuous", () => {
    const text = readFileSync(join(RULES_SRC, SETTLEMENT_DIR, "gameEvents.ts"), "utf8");
    for (const re of [COST_LITERALS[0]!, COST_LITERALS[1]!, COST_LITERALS[2]!]) expect(re.test(text)).toBe(true);
  });
});
