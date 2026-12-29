import { describe, expect, test } from "bun:test";
import { UNDISCLOSED_FEATURE_NAME, UNDISCLOSED_WEAPON_NAME } from "@lancer-vtt/domain";
import { displaySourceName } from "./narrate";

/**
 * Unit pins for {@link displaySourceName} — the one transform that turns a recorded raw id into
 * the word a player reads, shared by the narrator's receipt rows and `ResultCard.tsx`'s
 * provenance lines (`npc-feature-id-titling` 1.1).
 *
 * The record's `name` fields are raw ids **by contract** (`AccuracyContribution.name`,
 * `SaveContribution.name`, rider `DamageStep.source.name` — see their doc comments in
 * `packages/domain/src/encounter/steps.ts`: "Deliberately the raw id, not a display name"). The
 * engine has no compendium and the narrator may not look anything up
 * (`projects/resolution-narration/spec.md` rule 18), so this transform is the designed seam for
 * id → display name, and these tables are the whole specification of it.
 *
 * Three families, and the reason each one is here:
 *
 *  1. **NPC feature ids drop their trailing origin segment.** Every `npcf_*` id in the Massif NPC
 *     data ends in `_<owning class or template id>`; `npcf_bombard_cannon_bombard` read
 *     "Bombard Cannon Bombard" at the table. Measured 2026-09-16: 399 of the 401 features in
 *     `packages/compendium/test/fixtures/lancer-npc-data-v3.lcp` follow the convention, and no
 *     class or template id contains an underscore — so "drop the last segment" and "drop the
 *     origin id" are the same rule. That corpus claim is pinned separately, against the real
 *     archive, by `packages/compendium/src/npcFeatureOriginSuffix.pin.test.ts`.
 *  2. **Every other prefix is untouched.** A careless trailing-segment rule would damage
 *     `tg_accurate`, `t_crack_shot:2`, `ms_hunter_lock` and the prefix-less `everest_initiative`.
 *     Those cases are here to make that damage a red test rather than a table-side surprise.
 *  3. **An already-human name comes back byte-identical.** The transform splits on `[:_-]`, so
 *     before the guard a GM ruling's status name (`"GM Ruling: Called Shot"`, which reaches this
 *     function through `STATUS_VECTOR` → `effects/modifiers.ts` → the accuracy provenance row)
 *     rendered as `"GM Ruling  Called Shot"` — colon eaten, double space left behind. The guard is
 *     the raw-id grammar `^[a-z0-9_]+(:\d+)?$`: anything that fails it is returned verbatim.
 */
describe("displaySourceName — NPC feature ids drop the trailing origin segment", () => {
  const CASES: ReadonlyArray<readonly [string, string]> = [
    // The three ids the tracker measured reading doubled on a real display surface.
    ["npcf_bombard_cannon_bombard", "Bombard Cannon"],
    ["npcf_cluster_munitions_bombard", "Cluster Munitions"],
    ["npcf_hunker_down_assault", "Hunker Down"],
    // A TEMPLATE-owned feature strips its template id the same way a class-owned one does
    // (`npcf_shock_armor_veteran`, `origin: "npct_veteran"`, `name: "Shock Armor"` in the v3 LCP).
    ["npcf_shock_armor_veteran", "Shock Armor"],
  ];
  for (const [id, expected] of CASES) {
    test(`${id} → ${expected}`, () => {
      expect(displaySourceName(id)).toBe(expected);
    });
  }

  test("an `npcf_` id with only one segment after the prefix titles UNSTRIPPED — stripping would leave nothing", () => {
    // Synthetic: no such id exists in the corpus (the shortest is `npcf_blip_mirage`). The guard
    // exists so a one-segment id degrades to a readable word instead of an empty string.
    expect(displaySourceName("npcf_solo")).toBe("Solo");
  });
});

describe("displaySourceName — every non-`npcf_` id is titled exactly as before", () => {
  const CASES: ReadonlyArray<readonly [string, string]> = [
    ["tg_accurate", "Accurate"],
    ["t_crack_shot:2", "Crack Shot II"],
    ["ms_hunter_lock", "Hunter Lock"],
    // No known prefix at all: a frame trait id. Titled whole, last segment kept.
    ["everest_initiative", "Everest Initiative"],
    // A real multi-segment tag id keeps its last segment — proof the strip is prefix-gated, not
    // content-gated (`tg_heat_self` is a shipped overlay tag).
    ["tg_heat_self", "Heat Self"],
  ];
  for (const [id, expected] of CASES) {
    test(`${id} → ${expected}`, () => {
      expect(displaySourceName(id)).toBe(expected);
    });
  }
});

describe("displaySourceName — an already-human name passes through byte-identical", () => {
  const PASS_THROUGH: readonly string[] = [
    // The GM ruling that motivated the guard: `lvtt encounter ruling --status "GM Ruling: Called
    // Shot" --accuracy 2` printed `1 Accuracy net:  GM Ruling  Called Shot +1` before it.
    "GM Ruling: Called Shot",
    "Lock On",
    "Impaired",
    // The function's own doc comment named this one as the corruption it could not survive.
    "Anti-Materiel Rifle",
    // `accuracy-contribution-weapon-redaction` writes these two sentinels into recorded `name`
    // fields and relies on this guard to render them unchanged. Both contain a space, so both fail
    // the raw-id grammar. They must never be shortened to one lowercase word: `weapon` MATCHES the
    // grammar and would title to "Weapon". **Read from the SHIPPED constants, not re-typed as
    // literals** — a pin on a copy of the string would stay green while the real sentinel titled.
    UNDISCLOSED_WEAPON_NAME,
    UNDISCLOSED_FEATURE_NAME,
  ];
  for (const name of PASS_THROUGH) {
    test(`"${name}" is returned verbatim`, () => {
      expect(displaySourceName(name)).toBe(name);
    });
  }
});

describe("displaySourceName — the empty degrade", () => {
  test("an empty id reads as a generic effect rather than an empty cell", () => {
    expect(displaySourceName("")).toBe("an effect");
  });
});
