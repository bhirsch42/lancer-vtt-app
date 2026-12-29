/**
 * Unit proof for `CombatWindows.tsx`'s Boost-only opt-in-rider resolution funnel —
 * {@link resolveActionRiderChoices}, the pure function `UnitActionRow` calls to turn its local
 * `deviations` state into the explicit `choices` map the `boost` command carries. Modeled on
 * `../../routes/home/skirmishFireChoices.test.ts` (the weapon-side sibling): no jsdom/headless
 * React renderer in this repo, so the function is exported and pinned directly against a
 * constructed `OptInActionRiderPrompt[]` + deviations map rather than rendering `UnitActionRow`
 * and driving a click.
 *
 * **This is the anti-lying-UI proof.** The engine is fail-closed: a missing `optIn:<name>` answer
 * DECLINES. A checkbox that renders ticked (because the player touched nothing and the clause is
 * authored `optInDefault: true`) MUST cause an explicit `"true"` on the wire — if it doesn't, the
 * rider silently never fires and the UI has lied.
 */
import { describe, expect, test } from "bun:test";
import type { OptInActionRiderPrompt } from "@lancer-vtt/domain";
import { resolveActionRiderChoices } from "./CombatWindows";

const flying: OptInActionRiderPrompt = { key: "optIn:flying", name: "flying", label: "Flying", default: true };
const reposition: OptInActionRiderPrompt = { key: "optIn:reposition", name: "reposition", label: "Reposition", default: false };

describe("resolveActionRiderChoices — UnitActionRow's Boost opt-in-rider resolution funnel", () => {
  test("1. a default-ON rider, untouched by the player, resolves to explicit \"true\" — the anti-lying-UI proof", () => {
    const resolved = resolveActionRiderChoices([flying], {});
    expect(resolved).toEqual({ "optIn:flying": "true" });
  });

  test("2. unticking a default-ON rider sends explicit \"false\" (never absence)", () => {
    const resolved = resolveActionRiderChoices([flying], { "optIn:flying": "false" });
    expect(resolved["optIn:flying"]).toBe("false");
  });

  test("2b. the engine-facing consequence of unticking: the value is NOT the accepting \"true\"", () => {
    const resolved = resolveActionRiderChoices([flying], { "optIn:flying": "false" });
    expect(resolved["optIn:flying"]).not.toBe("true");
  });

  test("3. ticking a default-OFF rider sends explicit \"true\"", () => {
    const resolved = resolveActionRiderChoices([reposition], { "optIn:reposition": "true" });
    expect(resolved["optIn:reposition"]).toBe("true");
  });

  test("4. a default-OFF rider left untouched resolves to explicit \"false\", present not absent", () => {
    const resolved = resolveActionRiderChoices([reposition], {});
    expect(resolved).toHaveProperty("optIn:reposition");
  });

  test("4b. the explicit-wire-value property: the present value IS \"false\"", () => {
    const resolved = resolveActionRiderChoices([reposition], {});
    expect(resolved["optIn:reposition"]).toBe("false");
  });

  test("5. a stale deviation key with NO corresponding rider is dropped from the resolved map", () => {
    // Simulates a deviation left over from a previously-selected combatant (the row's combatant-
    // scoped `key`, `UnitActionColumn`'s doc, normally resets this to `{}` on a switch — this test
    // exercises the resolver's own defensive behavior if a stale key ever reached it regardless).
    const resolved = resolveActionRiderChoices([reposition], { "optIn:flying": "true", "optIn:reposition": "true" });
    expect(resolved).not.toHaveProperty("optIn:flying");
  });

  test("5b. positive control for test 5: on the SAME call, the live rider's key IS present", () => {
    const resolved = resolveActionRiderChoices([reposition], { "optIn:flying": "true", "optIn:reposition": "true" });
    expect(resolved).toEqual({ "optIn:reposition": "true" });
  });

  test("6. empty riders resolves to an empty object, regardless of stray deviation state", () => {
    const resolved = resolveActionRiderChoices([], { "optIn:flying": "true" });
    expect(resolved).toEqual({});
  });

  test("7. two riders resolve independently — one deviated, one at its authored default", () => {
    const resolved = resolveActionRiderChoices([flying, reposition], { "optIn:reposition": "true" });
    expect(resolved).toEqual({ "optIn:flying": "true", "optIn:reposition": "true" });
  });

  test("8. the authored default is read PER RIDER, not globally — an ON and an OFF rider, both untouched, resolve oppositely", () => {
    // The authored default must be read PER RIDER. Hardcoding it — accepting every rider, or
    // declining every rider — restores exactly the auto-Flying (and its fall hazard) the checkbox
    // exists to make a chosen risk, since the shipped carriers (`ms_rapid_burst_jump_jet_system`,
    // `pg_mobility_hardsuit`) are authored `optInDefault: false`. With NOTHING touched, two riders
    // whose authored defaults DIFFER must resolve to different values in the same call.
    const resolved = resolveActionRiderChoices([flying, reposition], {});
    expect(resolved).toEqual({ "optIn:flying": "true", "optIn:reposition": "false" });
  });
});
