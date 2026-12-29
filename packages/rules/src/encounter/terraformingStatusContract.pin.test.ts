/**
 * **The cross-lane status-name pin** — the one assertion that ties the
 * ENGINE's `TERRAFORMING_STATUS` to the string the CAMPAIGN CONTENT actually grants.
 *
 * **Why this file exists.** The rig is identified by a bare status name. The engine reads it
 * (`@lancer-vtt/domain`'s `TERRAFORMING_STATUS`, consulted by `classifyOccupant`/
 * `movementContext`/`bulldozeSweep`); the content grants it (`packs/session-one/sidecar/overlay/
 * npcf_terraforming_treads.json`'s `add_status`). Nothing between them is typed — the overlay
 * schema takes a plain `z.string()` — so the two can disagree and **every** other gate still
 * passes: the pack parses, `overlay validate` exits 0, the sidecar backstop is happy, the server
 * boots, the rig spawns and shows the status on its card, the full suite is green, and the rig
 * simply never bulldozes. That is a defect you find at the table, mid-encounter, with players
 * watching.
 *
 * It is not hypothetical. The two lanes building this feature in parallel independently picked
 * two different strings roughly forty minutes apart, and it was caught only because both happened
 * to describe their design before building. This pin replaces that luck with a red test.
 *
 * **What it pins, and in which direction.** Content is authoritative on the name (it was
 * authoring first). So this reads the SHIPPED
 * overlay JSON off disk and asserts the engine constant matches it — not the reverse, and never
 * two hand-copied literals compared to each other, which would pass while both drifted from the
 * real file. Rename the status in the pack and this goes red until the engine follows.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { TERRAFORMING_STATUS } from "@lancer-vtt/domain";

/** The shipped overlay entry that grants the rig its marker — the campaign pack's own file, read raw. */
const OVERLAY_PATH = join(import.meta.dir, "../../../../packs/session-one/sidecar/overlay/npcf_terraforming_treads.json");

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

describe("cross-lane contract — the engine's status name IS the one the campaign pack grants", () => {
  test("every `status` literal in the shipped Terraforming Treads overlay equals TERRAFORMING_STATUS", () => {
    const shipped = JSON.parse(readFileSync(OVERLAY_PATH, "utf8")) as unknown;
    const names = [...new Set(statusLiterals(shipped))];

    // Guard the guard: if the entry stopped naming ANY status (a re-author to a different
    // mechanism), an empty `names` would make the equality below vacuously true. This is the
    // difference between a pin and a hollow assertion.
    expect(names.length).toBeGreaterThan(0);

    expect(names).toEqual([TERRAFORMING_STATUS]);
  });
});
