import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { validateCodexContent } from "./validate";

/**
 * The tripwire for `codex/session-one.codex.json` — the file the server actually serves
 * to every player (`backend/src/world/fsStore.ts` reads `<world>/codex.json` by exact
 * name; a companion file beside it is never served).
 *
 * **This test's whole job is to be specific and loud.** It hardcodes the campaign's
 * withheld entries and facts (rather than deriving them from anything) so that a future
 * edit which reintroduces one of them — a merge, a copy-paste, a careless content
 * change — fails here with the exact id named, instead of silently shipping the mystery
 * to a player's browser on the next deploy. See `projects/codex-v1.md`'s hazard note and
 * `codex/README.md`.
 *
 * **When the developer deliberately issues one of these records to the table, delete its id
 * (or its `(entryId, factId)` pair) from the list below** — and strip the `hidden: true` the
 * record still carries in the holding file, which the third test catches. Going red on a real
 * issuance is intended: an issuance that leaves the list intact is indistinguishable from an
 * accidental reintroduction, and this list is what tells the two apart. `codex/README.md`'s
 * "two-file split" section carries the issuance procedure.
 *
 * **These lists are duplicated in `frontend/e2e/codex-window.e2e.ts`**, which makes the same
 * assertions against the payload served over HTTP rather than the file on disk. An issuance
 * must edit both — that flow is not part of `bun run test`, so a half-done edit stays green
 * here and reds only on the next e2e run.
 */

const SEED_PATH = join(import.meta.dir, "../../../../codex/session-one.codex.json");

const WITHHELD_ENTRY_IDS = [
  "night-guild",
  "withheld-person-a",
  "withheld-person-b",
  "withheld-person-c",
] as const;

const WITHHELD_FACT_PAIRS: ReadonlyArray<readonly [entryId: string, factId: string]> = [["example-entry", "example-fact"]];

function readSeed(): unknown {
  return JSON.parse(readFileSync(SEED_PATH, "utf8"));
}

/** True if any object anywhere in the tree carries a `hidden` key, own or inherited. */
function containsHiddenKey(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsHiddenKey);
  if (value !== null && typeof value === "object") {
    if ("hidden" in (value as Record<string, unknown>)) return true;
    return Object.values(value as Record<string, unknown>).some(containsHiddenKey);
  }
  return false;
}

describe("codex/session-one.codex.json — the served seed carries no withheld content", () => {
  test("none of the 4 withheld entry ids appears in the served file", () => {
    const raw = readSeed() as { entries?: Array<{ id?: string }> };
    const entryIds = new Set((raw.entries ?? []).map((e) => e.id));
    for (const id of WITHHELD_ENTRY_IDS) {
      expect(entryIds.has(id)).toBe(false);
    }
  });

  test("none of the 13 withheld (entryId, factId) pairs appears in the served file", () => {
    const raw = readSeed() as {
      entries?: Array<{ id?: string; facts?: Array<{ id?: string }> }>;
    };
    const entries = raw.entries ?? [];
    for (const [entryId, factId] of WITHHELD_FACT_PAIRS) {
      const entry = entries.find((e) => e.id === entryId);
      // The entry may itself be withheld (and thus absent) — either way, the pair must
      // not be reachable in the served file.
      if (entry === undefined) continue;
      const factIds = (entry.facts ?? []).map((f) => f.id);
      expect(factIds.includes(factId)).toBe(false);
    }
  });

  test("no object anywhere in the tree carries a `hidden` key — the served file IS the gate", () => {
    const raw = readSeed();
    expect(containsHiddenKey(raw)).toBe(false);
  });

  test("the served file validates, strictly — the repo-versioned seed can never dangle", () => {
    const raw = readSeed();
    const r = validateCodexContent(raw, { strict: true });
    expect(r.ok).toBe(true);
  });
});
