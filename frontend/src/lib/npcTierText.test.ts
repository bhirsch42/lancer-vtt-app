import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { loadPackFromZip } from "@lancer-vtt/compendium";
import {
  NPC_TIERS,
  asNpcTier,
  interpolateTierTokens,
  npcTierTokens,
  statAtTier,
  type NpcTier,
} from "./npcTierText";

const FIXTURES = join(import.meta.dir, "..", "..", "..", "packages", "compendium", "test", "fixtures");
const bytes = (f: string): Uint8Array => new Uint8Array(readFileSync(join(FIXTURES, f)));

describe("interpolateTierTokens — the three measured token shapes", () => {
  test("a per-tier slash list resolves to its tier-th part", () => {
    const t = "automatically dealing {3/4/6} Kinetic damage";
    expect(interpolateTierTokens(t, 1)).toBe("automatically dealing 3 Kinetic damage");
    expect(interpolateTierTokens(t, 2)).toBe("automatically dealing 4 Kinetic damage");
    expect(interpolateTierTokens(t, 3)).toBe("automatically dealing 6 Kinetic damage");
  });

  test("a RAGGED slash list resolves too — the parts are not parsed as numbers", () => {
    // `{+0/+2d6/+3d6}` (npcf_extra_deadly_ultra) is the reason the rule splits on "/" and takes a
    // part verbatim. A numeric-only implementation would leave braces on the Ultra's crit text.
    const t = "deals {+0/+2d6/+3d6} bonus damage";
    expect(interpolateTierTokens(t, 1)).toBe("deals +0 bonus damage");
    expect(interpolateTierTokens(t, 3)).toBe("deals +3d6 bonus damage");
  });

  test("a stat reference resolves against the owning class's stats, per tier and case-insensitively", () => {
    const stats = { speed: [5, 6, 7] };
    expect(interpolateTierTokens("Fly {speed} in any direction", 1, stats)).toBe("Fly 5 in any direction");
    expect(interpolateTierTokens("Fly {speed} in any direction", 3, stats)).toBe("Fly 7 in any direction");
    // npcf_charge_cataphract uppercases it.
    expect(interpolateTierTokens("Move {SPEED} spaces", 2, stats)).toBe("Move 6 spaces");
  });

  test("a stat reference against a SCALAR stat resolves the same at every tier", () => {
    const stats = { speed: 4 };
    for (const tier of NPC_TIERS) expect(interpolateTierTokens("Fly {speed}", tier, stats)).toBe("Fly 4");
  });
});

describe("interpolateTierTokens — honest degrade", () => {
  test("an unresolvable token is left VERBATIM, never blanked", () => {
    // The failure this guards against is silent: a blanked token reads as finished copy, while a
    // surviving brace reads as obviously-unrendered content someone will file.
    expect(interpolateTierTokens("Fly {speed} spaces", 1)).toBe("Fly {speed} spaces");
    expect(interpolateTierTokens("Fly {speed} spaces", 1, { hp: [1, 2, 3] })).toBe("Fly {speed} spaces");
    expect(interpolateTierTokens("a {mystery} thing", 1, { speed: 5 })).toBe("a {mystery} thing");
    expect(interpolateTierTokens("an {} empty token", 1)).toBe("an {} empty token");
  });

  test("a short slash list clamps to its last part rather than reading off the end", () => {
    expect(interpolateTierTokens("{1/2}", 3)).toBe("2");
  });

  test("text with no tokens is returned unchanged, and multiple tokens all resolve", () => {
    expect(interpolateTierTokens("plain prose", 2)).toBe("plain prose");
    expect(interpolateTierTokens("{1/2/3} and {4/5/6}", 2)).toBe("2 and 5");
  });
});

describe("statAtTier", () => {
  test("reads a per-tier array, and treats a scalar as tier-invariant", () => {
    expect(statAtTier([10, 12, 14], 2)).toBe(12);
    // v3 collapses a stat that doesn't scale to a scalar; it is the SAME at every tier, not absent.
    for (const tier of NPC_TIERS) expect(statAtTier(8, tier)).toBe(8);
  });

  test("unwraps v2's nested `size` array and clamps a short array", () => {
    expect(statAtTier([[1], [1], [1]], 3)).toBe(1);
    expect(statAtTier([5], 3)).toBe(5);
  });

  test("an absent or unusable stat is undefined, not 0", () => {
    // 0 is a real armor value; conflating "absent" with 0 would print a wrong number.
    expect(statAtTier(undefined, 1)).toBeUndefined();
    expect(statAtTier([], 1)).toBeUndefined();
    expect(statAtTier(0, 1)).toBe(0);
  });
});

describe("asNpcTier", () => {
  test("passes 1/2/3 through and clamps anything else to 1", () => {
    expect(asNpcTier(2)).toBe(2);
    expect(asNpcTier(3)).toBe(3);
    for (const bad of [undefined, 0, 4, -1, 1.5]) expect(asNpcTier(bad)).toBe(1);
  });
});

describe("the real packs leave NO unresolved token behind", () => {
  /**
   * The whole-corpus proof for 2.3. It sweeps every string field of every NPC record in both
   * shipped packs, interpolates at each tier with the owning class's stats where reachable, and
   * asserts nothing brace-shaped survives.
   *
   * It is deliberately a sweep and not a fixture list: the token vocabulary is the pack's to
   * change, and a hand-listed set of forms would go quietly stale on the next Massif release
   * while still passing.
   */
  function sweep(file: string): { scanned: number; leftover: { where: string; token: string }[] } {
    const pack = loadPackFromZip(bytes(file));
    const classStats = new Map<string, Record<string, unknown>>();
    for (const c of pack.items.npc_class) {
      const stats = (c as { stats?: unknown }).stats;
      if (stats !== null && typeof stats === "object") classStats.set(c.id, stats as Record<string, unknown>);
    }
    const leftover: { where: string; token: string }[] = [];
    let scanned = 0;

    const walk = (value: unknown, where: string, stats: Record<string, unknown> | undefined): void => {
      if (typeof value === "string") {
        scanned += npcTierTokens(value).length;
        for (const tier of NPC_TIERS) {
          for (const token of npcTierTokens(interpolateTierTokens(value, tier, stats))) {
            leftover.push({ where: `${where} @T${tier}`, token });
          }
        }
        return;
      }
      if (value === null || typeof value !== "object") return;
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) walk(v, `${where}.${k}`, stats);
    };

    for (const c of pack.items.npc_class) walk(c, `npc_class/${c.id}`, classStats.get(c.id));
    for (const t of pack.items.npc_template) walk(t, `npc_template/${t.id}`, undefined);
    for (const f of pack.items.npc_feature) {
      const origin = (f as { origin?: unknown }).origin;
      walk(f, `npc_feature/${f.id}`, typeof origin === "string" ? classStats.get(origin) : undefined);
    }
    return { scanned, leftover };
  }

  test("v3 — every token in the LIVE pack resolves at all three tiers", () => {
    const { scanned, leftover } = sweep("lancer-npc-data-v3.lcp");
    expect(leftover).toEqual([]);
    // Non-vacuity, pinned exactly rather than as a floor: the fixture is tracked, byte-stable
    // bytes, so a changed count means the PACK changed and this sweep should be re-read, not
    // that a threshold drifted.
    expect(scanned).toBe(106);
  });

  test("v2 — every token resolves too", () => {
    // v2's `origin` is a display object rather than a class id, so a `{speed}` there would be
    // unresolvable by construction. It passes because v2 carries no stat-reference tokens at all
    // — every one of its tokens is a slash list, which needs no stats.
    const { scanned, leftover } = sweep("lancer-core-npcs-v2.lcp");
    expect(leftover).toEqual([]);
    expect(scanned).toBe(79);
  });
});

describe("the tokens the packs actually carry", () => {
  test("both packs' token vocabulary is the three measured shapes and nothing else", () => {
    // Pins the premise `interpolateTierTokens` is built on. If Massif ships a fourth shape, this
    // fails HERE with the new form named, rather than the sweep above failing with a leftover
    // brace and no clue what changed.
    const forms = new Set<string>();
    const collect = (value: unknown): void => {
      if (typeof value === "string") {
        for (const t of npcTierTokens(value)) forms.add(t);
        return;
      }
      if (value === null || typeof value !== "object") return;
      for (const v of Object.values(value as Record<string, unknown>)) collect(v);
    };
    for (const file of ["lancer-core-npcs-v2.lcp", "lancer-npc-data-v3.lcp"]) {
      const pack = loadPackFromZip(bytes(file));
      for (const t of ["npc_class", "npc_template", "npc_feature"] as const) {
        for (const item of pack.items[t]) collect(item);
      }
    }
    const slashLists = [...forms].filter((f) => f.includes("/"));
    const statRefs = [...forms].filter((f) => !f.includes("/"));
    expect(forms.size).toBe(29);
    expect(slashLists.length).toBe(27);
    expect(statRefs.sort()).toEqual(["{SPEED}", "{speed}"]);
  });
});

describe("NpcTier typing", () => {
  test("NPC_TIERS is the three tiers", () => {
    const tiers: NpcTier[] = [...NPC_TIERS];
    expect(tiers).toEqual([1, 2, 3]);
  });
});
