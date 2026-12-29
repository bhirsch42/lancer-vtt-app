import { describe, expect, test } from "bun:test";
import { SEED_ENTRIES } from "@lancer-vtt/rules";
import {
  BIOLOGICAL_STATUS,
  BLINDED_STATUS,
  SOFT_COVER_STATUS,
  CASCADING_STATUS,
  COMPCON_ENGAGED_STATUS,
  DEAD_STATUS,
  DISENGAGED_STATUS,
  DOWN_AND_OUT_STATUS,
  FLYING_STATUS,
  GRAPPLED_STATUS,
  HIDDEN_STATUS,
  IMMOBILIZED_STATUS,
  INVISIBLE_STATUS,
  JAMMED_STATUS,
  JOCKEYED_STATUS,
  JOCKEYING_STATUS,
  PRONE_STATUS,
  RIDDEN_STATUS,
  RIDING_STATUS,
  SHUT_DOWN_STATUS,
  SLOWED_STATUS,
  UNPILOTED_STATUS,
} from "@lancer-vtt/domain";
import { STATUS_BLURBS, expiryLabel, statusBlurb } from "./statusCatalog";

describe("statusBlurb", () => {
  test("COMP/CON Engaged says the talents and core bonuses don't apply, and how control comes back (Core p.106)", () => {
    expect(statusBlurb(COMPCON_ENGAGED_STATUS)).toContain("your talents and core bonuses don't apply; take control back at the start of a later turn");
  });

  test("known name (Engaged) keeps the resolved-decision-3 blurb", () => {
    expect(statusBlurb("Engaged")).toBe(
      "adjacent to a hostile; ranged attacks against non-adjacent targets are harder",
    );
  });

  test("known name (Disengaged) keeps the resolved-decision-3 blurb", () => {
    expect(statusBlurb("Disengaged")).toBe("ignoring engagement while moving this turn");
  });

  test("a newly-covered condition (Stunned) resolves to its RAW one-liner", () => {
    expect(statusBlurb("Stunned")).toBe(
      "evasion capped at 5; auto-fails HULL and AGILITY checks and saves; can't move, act, or overcharge",
    );
  });

  // The seventh correction of one defect family: user-facing copy stating a mechanic the engine
  // implements differently. Here the threshold was INVERTED — "at or below half" told a GM the cool
  // mech was the smoking one. Core p.62: "Characters are in the DANGER ZONE when half or more of
  // their heat is filled in"; the tag glossary (p.104) prices it as "heat equal to at least half of
  // their HEAT CAP"; our gate is `heat >= maxHeat/2` (`packages/rules/.../predicate.ts`). Pinned in
  // BOTH directions so ordinary copy polish can't re-break it while an inversion can't pass.
  test("Danger Zone names the threshold in the RAW direction — at or ABOVE half, never below", () => {
    const blurb = statusBlurb("Danger Zone") ?? "";
    expect(blurb).toContain("at or above half of maximum heat capacity");
    expect(blurb).not.toMatch(/at or below/);
  });

  test("unknown / homebrew name returns undefined, never throws", () => {
    expect(statusBlurb("Some Homebrew Status")).toBeUndefined();
    expect(statusBlurb("")).toBeUndefined();
  });

  test("every catalogued blurb is a non-empty single line", () => {
    for (const [name, blurb] of Object.entries(STATUS_BLURBS)) {
      expect(blurb.includes("\n")).toBe(false);
      expect(blurb.length).toBeGreaterThan(0);
      expect(name.length).toBeGreaterThan(0);
    }
  });
});

describe("catalog completeness — every status the engine can stamp has a blurb", () => {
  // The overlay seed catalog (`@lancer-vtt/rules`) is the authoritative RAW status/condition
  // vocabulary — its non-action, non-tag, non-fixture entries are exactly the 8 statuses +
  // 7 conditions + the non-core buffs. Deriving the set from `SEED_ENTRIES` (rather than
  // restating it) means a newly-seeded status fails this test until it gets a line in the catalog.
  const seedStatusNames = SEED_ENTRIES.map((e) => e.id).filter((id) => !/^(act_|fx_|tg_)/.test(id));

  test.each(seedStatusNames)("overlay catalog status %s has a non-empty blurb", (name) => {
    expect(statusBlurb(name)).toBeTruthy();
  });

  // The engine-invented composites/markers live as `*_STATUS` constants (`@lancer-vtt/domain`),
  // not overlay entries — a combatant can carry any of them, so the chip tooltip must describe
  // them too. Tied to the exported constants so a new marker forces a blurb here.
  const markerNames = [
    BLINDED_STATUS,
    SOFT_COVER_STATUS,
    HIDDEN_STATUS,
    SHUT_DOWN_STATUS,
    BIOLOGICAL_STATUS,
    JAMMED_STATUS,
    SLOWED_STATUS,
    PRONE_STATUS,
    GRAPPLED_STATUS,
    IMMOBILIZED_STATUS,
    INVISIBLE_STATUS,
    DOWN_AND_OUT_STATUS,
    DEAD_STATUS,
    CASCADING_STATUS,
    COMPCON_ENGAGED_STATUS,
    UNPILOTED_STATUS,
    JOCKEYING_STATUS,
    JOCKEYED_STATUS,
    RIDING_STATUS,
    RIDDEN_STATUS,
    DISENGAGED_STATUS,
    FLYING_STATUS,
  ];

  test.each(markerNames)("engine marker status %s has a non-empty blurb", (name) => {
    expect(statusBlurb(name)).toBeTruthy();
  });
});

describe("expiryLabel", () => {
  test("the un-informative default `until_removed` yields no badge", () => {
    expect(expiryLabel({ kind: "until_removed" })).toBeUndefined();
  });

  test("turn-scoped expiries humanize to a readable phrase", () => {
    expect(expiryLabel({ kind: "save_ends" })).toBe("save ends");
    expect(expiryLabel({ kind: "turn", edge: "end", who: "target" })).toBe("until end of its next turn");
    expect(expiryLabel({ kind: "end_of_round" })).toBe("until end of round");
    expect(expiryLabel({ kind: "scene" })).toBe("this scene");
  });

  test("the newly-expressible target/start combo humanizes too", () => {
    expect(expiryLabel({ kind: "turn", edge: "start", who: "target" })).toBe("until start of its next turn");
    expect(expiryLabel({ kind: "turn", edge: "start", who: "source" })).toBe("until source's next turn starts");
  });
});

describe("NPC-feature marks carry their RAW riders", () => {
  test("Sniper's Mark names the free Drop Prone (Sniper p.309) and that it ends only on transfer", () => {
    const blurb = statusBlurb("Sniper's Mark");
    expect(blurb).toContain("drop Prone as a free action");
    expect(blurb).toContain("until the Sniper marks someone else");
  });

  test("Crush Targeting Target names the +3 difficulty and its Goliath-keyed expiry (Goliath p.300)", () => {
    const blurb = statusBlurb("Crush Targeting Target");
    expect(blurb).toContain("+3 difficulty");
    expect(blurb).toContain("until the start of that Goliath's next turn");
  });
});
