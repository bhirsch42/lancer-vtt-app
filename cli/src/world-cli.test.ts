/**
 * `lvtt world sidecars` formatter tests (`sidecar-per-entry-unresolvable-skip` 2.1).
 *
 * Pure formatter over hand-built {@link WorldSidecarLoadReport} fixtures — no server, no
 * network. The transport half is proved end-to-end against a real booted server by
 * `cli/proofs/sidecar-unresolvable-skip.test.ts` (2.2); what's worth pinning HERE is the shape of
 * the text a GM reads mid-session and the arithmetic behind it, neither of which needs a
 * server to be wrong.
 *
 * The load-bearing case is `declaredTotal`: the verb derives the declared entry count as
 * `accepted + rejected + unresolvable` rather than reading the served `manifest.json`, because
 * the manifest is precisely the surface this verb exists to replace (it counts what a pack
 * DECLARES, not what loaded). A fixture with all three buckets non-empty is what keeps that
 * derivation honest.
 */
import { describe, expect, test } from "bun:test";
import type { WorldSidecarLoadReport } from "@lancer-vtt/shared";
import { formatLoadReport } from "./world-cli";

const SOURCE = "http://localhost:3001";

/**
 * A DELIBERATELY FROZEN Phase-6-era snapshot of the shipped world's shape (138 declared, nine
 * `npcf_*` unresolvable, 129 accepted). It is a hand-built fixture for a pure formatter, NOT a
 * pin on the current shipped sidecar — the real id set lives in the four count pins named in
 * `docs/agents/memories/pack-authoring.md` and has grown since (thirty-eight ids / 184 declared as
 * of the `content-burn-2026-09-17` retirement fold, which followed the twelve-entry Monstrosity
 * batch, `immunity-foldwide`, the Witch/Aegis batch
 * and `npc-features-fielded-roster` Phase 9's fielded-roster batch). Do not chase it forward: what this file asserts is
 * the ARITHMETIC and the RENDERED TEXT, and a moving fixture would only make the expected
 * strings churn without testing anything more.
 */
function shippedShape(): WorldSidecarLoadReport {
  const unresolvable = [
    "npcf_charge_cataphract",
    "npcf_impale_cataphract",
    "npcf_pause_engine_bastion",
    "npcf_point_defense_shield_cataphract",
    "npcf_prowl_specter",
    "npcf_siege_armor_bombard",
    "npcf_stampede_defense_berserker",
    "npcf_trample_cataphract",
    "npcf_weakness_analyzer_specter",
  ].map((id) => ({ id, reason: "no loaded pack provides this id — it belongs to an NPC content pack (.lcp)" }));
  return {
    acceptedEntryCount: 129,
    sidecars: [{ name: "core-rulebook", accepted: 129, rejected: [], unresolvable }],
    dropped: [],
  };
}

describe("formatLoadReport", () => {
  test("the summary line is the same sentence the server logs at boot", () => {
    const lines = formatLoadReport(shippedShape(), SOURCE);
    expect(lines[0]).toBe(`world sidecars — ${SOURCE}`);
    // Word-for-word `world/rooms.ts`'s boot line, so a GM comparing a boot log against this
    // verb sees ONE claim rather than two phrasings of one claim.
    expect(lines[1]).toBe("  core-rulebook: 129 of 138 entries accepted (9 unresolvable, 0 schema-rejected)");
    expect(lines.at(-1)).toBe("  total accepted: 129");
  });

  test("every unresolvable id is named with its reason, not just counted", () => {
    const lines = formatLoadReport(shippedShape(), SOURCE).join("\n");
    // The whole point of the surface: a count tells you something is missing, an id tells you
    // WHICH pack to install.
    expect(lines).toContain("    unresolvable  npcf_prowl_specter — no loaded pack provides this id");
    expect(lines).toContain("npcf_impale_cataphract");
    for (const id of shippedShape().sidecars[0]!.unresolvable) expect(lines).toContain(id.id);
  });

  test("declared total is derived from all three buckets, never read off a manifest", () => {
    // 2 accepted + 1 schema-rejected + 1 unresolvable = 4 declared. A verb that trusted a
    // manifest count here would print a number unrelated to what actually loaded — which is
    // the drift this family was built to expose.
    const mixed: WorldSidecarLoadReport = {
      acceptedEntryCount: 2,
      sidecars: [
        {
          name: "drifted",
          accepted: 2,
          rejected: [{ id: "ms_bad_shape", reason: "effects.0.until: Expected object, received string" }],
          unresolvable: [{ id: "npcf_absent", reason: "no loaded pack provides this id — it belongs to an NPC content pack (.lcp)" }],
        },
      ],
      dropped: [],
    };
    const lines = formatLoadReport(mixed, SOURCE);
    expect(lines[1]).toBe("  drifted: 2 of 4 entries accepted (1 unresolvable, 1 schema-rejected)");
    expect(lines.join("\n")).toContain("    rejected      ms_bad_shape — effects.0.until: Expected object, received string");
  });

  test("a pack-level drop is reported distinctly from a per-entry skip", () => {
    // `dropped` is the structural bucket (bad manifest, stray file) — before this report
    // existed it was logged at boot and then invisible. It must not read like a per-entry skip.
    const dropped: WorldSidecarLoadReport = {
      acceptedEntryCount: 0,
      sidecars: [],
      dropped: [{ name: "broken", reason: "manifest declares entry \"x\" but no overlay/ file provides it" }],
    };
    const lines = formatLoadReport(dropped, SOURCE).join("\n");
    expect(lines).toContain("  broken: DROPPED — manifest declares entry");
    expect(lines).toContain("  total accepted: 0");
    expect(lines).not.toContain("unresolvable");
  });

  test("a world with no sidecars says so rather than printing an empty report", () => {
    const empty: WorldSidecarLoadReport = { acceptedEntryCount: 0, sidecars: [], dropped: [] };
    expect(formatLoadReport(empty, SOURCE)).toEqual([
      `world sidecars — ${SOURCE}`,
      "  (this world holds no sidecar packs)",
    ]);
  });
});
