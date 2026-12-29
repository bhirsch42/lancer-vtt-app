import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { v3ZipToRawPack } from "./index";

/**
 * Corpus pin for the id convention `displaySourceName` relies on
 * (`packages/rules/src/encounter/narrate/narrate.ts`, `npc-feature-id-titling` 1.4).
 *
 * **The claim under test.** Every `npcf_*` id in the Massif NPC data ends in `_<the bare id of the
 * class or template that owns it>`, so a narrator can drop that trailing segment to recover the
 * feature's own name — `npcf_bombard_cannon_bombard` → "Bombard Cannon" instead of the doubled
 * "Bombard Cannon Bombard" a player read before the fix. The transform has no compendium to look
 * anything up in (the engine excludes it by design, `referee/types.ts`; the narrator may not look
 * anything up, `projects/resolution-narration/spec.md` rule 18), so it applies the convention
 * blind. **This file is what makes that blind rule safe**: a future NPC data drop that breaks the
 * convention fails here, loudly, instead of quietly mis-rendering at the table.
 *
 * **Why this lives in `packages/compendium`.** The claim is about the bytes in the real `.lcp`
 * archive, and this package is the one whose test harness already unzips it
 * (`npc-lcp-fixtures.test.ts`). The consumer's own unit table lives beside the consumer
 * (`narrate.displaySourceName.test.ts`); no import crosses between them, deliberately — compendium
 * does not depend on rules.
 *
 * **Why `v3ZipToRawPack` and not `loadPackFromZip`.** The v3 layout states the class→feature edge
 * on the FEATURE side, as `origin: "npcc_ace"`. `loadPackFromZip` consumes that edge to rebuild
 * the owners' `base_features`/`optional_features`; the raw shredder hands back the feature records
 * with `origin` still on them, which is the field this pin has to read.
 *
 * The counts are exact rather than "greater than", for the same reason the sibling fixture test
 * pins 33/12/401: a shredder regression that returned a subset would satisfy any loose bound.
 */
const V3_LCP = join(import.meta.dir, "..", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** The two features that do NOT end in their origin's bare id, each with the reason it is allowed. */
const EXCEPTIONS: Readonly<Record<string, string>> = {
  // A deprecated tombstone. It declares no `origin` at all, so there is nothing for its id to end
  // in; `npc-lcp-fixtures.test.ts` pins it separately as the pack's one unlinkable feature.
  // `name: "Got Your Back (DEPRECATED)"`, `effect: "…now collected in the Covering Fire trait."`
  npcf_got_your_back_archer: "deprecated tombstone, declares no origin",
  // A genuine data quirk: `origin: "npcc_human"`, `name: "Armored (Enhanced)"`, but the id ends in
  // `_enhanced`. Massif named this one after its variant, not its owner. It renders "Armored" —
  // the last segment is dropped anyway, which happens to be right here.
  npcf_armored_human_enhanced: 'origin is npcc_human but the id ends in the variant word "enhanced"',
};

function rawV3Pack(): { features: ReadonlyArray<Record<string, unknown>>; owners: ReadonlyArray<Record<string, unknown>> } {
  const { pack } = v3ZipToRawPack(new Uint8Array(readFileSync(V3_LCP)));
  return {
    features: pack.items.npc_feature as Record<string, unknown>[],
    owners: [...(pack.items.npc_class as Record<string, unknown>[]), ...(pack.items.npc_template as Record<string, unknown>[])],
  };
}

/** `npcc_bombard` → `bombard`. The narrator's strip works on segments, so this is the comparable half. */
function bareOwnerId(id: string): string {
  return id.replace(/^npc[ct]_/, "");
}

describe("NPC feature ids carry their owner as a trailing segment — the convention `displaySourceName` strips", () => {
  test("no class or template bare id contains an underscore — the premise that makes last-segment and origin the SAME rule", () => {
    // This is the load-bearing half. `displaySourceName` drops ONE trailing `_segment`; the
    // convention is stated in terms of the whole origin id. The two are equivalent only while
    // every owner's bare id is a single segment. If Massif ever ships `npcc_heavy_gunner`, the
    // one-segment strip would leave "… Heavy" glued on, and this assertion is what says so.
    const { owners } = rawV3Pack();
    expect(owners.length).toBe(45); // 33 classes + 12 templates
    const multiSegment = owners.map((o) => bareOwnerId(o.id as string)).filter((bare) => bare.includes("_"));
    expect(multiSegment).toEqual([]);
  });

  test("399 of the pack's 401 features end in `_<origin bare id>`, and the 2 that do not are exactly the named exceptions", () => {
    const { features } = rawV3Pack();
    expect(features.length).toBe(401);

    const conforming: string[] = [];
    const nonConforming: string[] = [];
    for (const f of features) {
      const id = f.id as string;
      const origin = f.origin;
      if (typeof origin !== "string" || !id.endsWith(`_${bareOwnerId(origin)}`)) nonConforming.push(id);
      else conforming.push(id);
    }

    expect(conforming.length).toBe(399);
    // Named, not merely counted: a swap of one exception for a different broken id would keep the
    // count at 2 and is exactly the drift this pin exists to catch.
    expect(nonConforming.sort()).toEqual(Object.keys(EXCEPTIONS).sort());
  });

  test("on every conforming id, dropping the LAST segment is the same edit as dropping the origin id", () => {
    // The equivalence stated end to end, per id, rather than inferred from the two assertions
    // above — this is the sentence the narrator's rule is a direct transcription of.
    const { features } = rawV3Pack();
    const disagreements: Array<{ id: string; byLastSegment: string; byOrigin: string }> = [];
    for (const f of features) {
      const id = f.id as string;
      const origin = f.origin;
      if (typeof origin !== "string" || id in EXCEPTIONS) continue;
      const byLastSegment = id.slice(0, id.lastIndexOf("_"));
      const byOrigin = id.slice(0, id.length - `_${bareOwnerId(origin)}`.length);
      if (byLastSegment !== byOrigin) disagreements.push({ id, byLastSegment, byOrigin });
    }
    expect(disagreements).toEqual([]);
  });

  test("the three ids the tracker measured reading doubled strip to their own names", () => {
    // The end-to-end sanity check, restating the narrator's rule locally (compendium must not
    // import rules). The authoritative expected values are the pack's own `name` fields.
    const { features } = rawV3Pack();
    const byId = new Map(features.map((f) => [f.id as string, f]));
    for (const [id, expectedName] of [
      ["npcf_bombard_cannon_bombard", "Bombard Cannon"],
      ["npcf_cluster_munitions_bombard", "Cluster Munitions"],
      ["npcf_hunker_down_assault", "Hunker Down"],
    ] as const) {
      const f = byId.get(id);
      expect({ id, present: f !== undefined }).toEqual({ id, present: true });
      expect({ id, name: f?.name }).toEqual({ id, name: expectedName });
      const titled = id
        .replace(/^npcf_/, "")
        .split("_")
        .slice(0, -1)
        .map((w) => `${w[0]!.toUpperCase()}${w.slice(1)}`)
        .join(" ");
      expect({ id, titled }).toEqual({ id, titled: expectedName });
    }
  });

  test("the punctuation residue is a KNOWN miss, not an undetected one", () => {
    // The project's stated non-goal, written down as a test so nobody re-derives it as a bug: an
    // id cannot carry a hyphen or an apostrophe, so two fielded features still render slightly
    // wrong and no id transform can reach them. If a future data drop ever puts the punctuation
    // into the id, this test fails and the residue can be retired.
    const { features } = rawV3Pack();
    const byId = new Map(features.map((f) => [f.id as string, f]));
    expect(byId.get("npcf_point_defense_shield_cataphract")?.name).toBe("Point-Defense Shield");
    expect(byId.get("npcf_snipers_mark_sniper")?.name).toBe("Sniper’s Mark");
  });
});
