/**
 * **The cross-lane status-name pin for Trampling** — the Trample sibling of
 * `terraformingStatusContract.pin.test.ts`. See that file's own doc for the full rationale
 * (`docs/agents/memories/test-evidence-discipline.md`'s "Cross-lane contracts" section): a bare
 * status name crossing the engine/content boundary through an ungated `z.string()` field can
 * drift silently past every other gate (parse, `overlay validate`, boot, spawn, the full suite)
 * and simply never fire at the table.
 *
 * **What it pins, and in which direction.** Content is authoritative on the name (it was
 * authored second, but the same direction rule applies: this reads the SHIPPED overlay JSON off
 * disk and asserts the engine constant matches it — never the reverse, and never two
 * hand-copied literals compared to each other, which would pass while both drift from the real
 * file. `npcf_trample_cataphract.json` shipped in `npc-features-fielded-roster` Phase 5.2, once
 * this pin was safe to widen from its Phase 5.1 constant-only stub.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TRAMPLING_STATUS } from "@lancer-vtt/domain";

/** The shipped overlay entry that grants the Cataphract its marker — the pack's own file, read raw. */
const OVERLAY_PATH = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay/npcf_trample_cataphract.json");

/** Every `status` string anywhere in a JSON blob — the atom's `add_status` and the guard's `has_status` alike. */
function statusLiterals(node: unknown, out: string[] = []): string[] {
  if (Array.isArray(node)) {
    for (const child of node) statusLiterals(child, out);
    return out;
  }
  if (node !== null && typeof node === "object") {
    for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
      if (key === "status" && typeof value === "string") out.push(value);
      else statusLiterals(value, out);
    }
    return out;
  }
  return out;
}

describe("cross-lane contract — the engine's Trampling status name IS the one the shipped pack grants", () => {
  test("every `status` literal in the shipped Trample overlay equals TRAMPLING_STATUS", () => {
    const shipped = JSON.parse(readFileSync(OVERLAY_PATH, "utf8")) as unknown;
    const names = [...new Set(statusLiterals(shipped))];

    // Guard the guard: if the entry stopped naming ANY status (a re-author to a different
    // mechanism), an empty `names` would make the equality below vacuously true. This is the
    // difference between a pin and a hollow assertion.
    expect(names.length).toBeGreaterThan(0);

    expect(names).toEqual([TRAMPLING_STATUS]);
  });
});
