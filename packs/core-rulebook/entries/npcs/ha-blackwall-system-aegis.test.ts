/**
 * Entry test — `npcf_ha_blackwall_system_aegis` (Aegis, OPTIONAL System, Limited 1, Full Action), Core p.287.
 *
 * The authoring history is in git at `4a83ea50`. The short version, because it is unusual and a reader
 * must not mistake this entry for a stub:
 *
 * **This entry is ADVISORY-ONLY on purpose, and the deploy half was verified UNAUTHORABLE — not skipped.**
 * RAW's wall covers a **Line 10** area starting within **Range 5**. `deploy_object` is the only wall
 * primitive, and its placement rule (`legalDirectedDeployCells`, enforced by `checkDirectedDeployPlacement`)
 * requires EVERY section to be adjacent to the DEPLOYER and to the previous section — which caps a Size-1
 * deployer's chain at its 8-cell neighbour ring. `sectionCount: 10` therefore has ZERO legal placements for
 * an Aegis at any tier (Size 1 at T1/T2/T3), so an authored `deploy_object` clause here could only ever
 * no-op while LOOKING exactly like the sibling `npcf_hardlight_cover_system_aegis`'s genuinely-placeable
 * `sectionCount: 3` clause. `test("REGRESSION WITNESS ...")` below re-measures that cap every run, so this
 * choice is re-justified from the engine rather than trusted from a comment. Shrinking the count to fit
 * would silently under-grant a printed number AND still get the geometry wrong (a ring hugging the Aegis,
 * not a line starting out at Range 5), and `create_area` admits only `shape: "disk"` + `grants: "soft_cover"`
 * — neither a Line nor hard cover. So the wall, and the whole blinkspace half (1d6, removal from play,
 * re-entry within Range 10), route to the GM through the `advisory` channel, per `npcf_rebound_ronin`.
 *
 * **What this entry test proves is genuinely live**, none of which holds without the entry:
 *   1. A REAL spawned Aegis carries the feature in `base.equippedSystems` and NEVER in
 *      `base.npcFeatureEffectIds` (the double-gather exclusion) — `verifyEntryCarrier` accepts it, and
 *      REJECTS both wrong vectors (an Aegis spawned without the optional pick; a `pilotEffectIds` fixture).
 *   2. The RAW action costs are engine-observable: `:0` resolves as a **full** action, `:1` as **quick**.
 *   3. Composite `<featureId>:<actionIndex>` addressing binds clause-to-action: `:0` fires ONLY the
 *      Generate advisories, `:1` ONLY the Dismiss advisory. The BARE id fires BOTH — which is exactly why
 *      the two-clause split is load-bearing, and is pinned here so nobody "simplifies" it away.
 *   4. Without the entry, activating is REFUSED outright (`has no overlay action`) — the compendium mints
 *      both rows off the feature's own `actions[]` regardless, so the honest degrade this entry replaces is
 *      a hard error, not silence.
 *   5. The row surfaces `targeting: "self"` (one click), NOT the ten-pick `targeting: "sites"` dead-end an
 *      authored `deploy_object` would have handed the GM.
 *
 *   6. The authored `limitedUses: {max: 1}` on Generate alone is what `spawnNpc` freezes: Generate spends the
 *      Limited 1 charge and Dismiss spends nothing. Spawned without the overlay, the feature's `tg_limited 1`
 *      caps both actions on one pool (`npc-limited-uncapped`).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import type { Combatant } from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  intentCost,
  legalDirectedDeployCells,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_ha_blackwall_system_aegis";
const GENERATE = `${ENTITY_ID}:0`;
const DISMISS = `${ENTITY_ID}:1`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** The three authored advisory strings, verbatim — the entry test asserts the SHIPPED artifact carries exactly these. */
const ADVISORY_WALL =
  "HA BLACKWALL SYSTEM — the wall is NOT placed by the engine; put it on the map by hand. RAW (Core p.287): a pitch-black wall of blinkspace 5 spaces high covering a Line 10 area starting within Range 5, all spaces free; it blocks line of sight, effects and attacks, and provides hard cover. No `deploy_object` clause is authored because one could NEVER fire: `deploy_object`'s placement wall (`legalDirectedDeployCells`/`checkDirectedDeployPlacement`) requires EVERY section to be adjacent to the deployer AND to the previous section, which caps a Size-1 deployer at its 8-cell neighbour ring and forbids any section out at Range 5 — measured: a 10-section deploy has ZERO legal first picks. Place 10 chain-adjacent Size-1 hard-cover, sight-blocking sections with the terrain-objects tool instead (demand line_deploy_at_range).";
const ADVISORY_BLINKSPACE =
  "BLACKWALL / BLINKSPACE — adjudicate by hand: every character that starts its turn in the wall, or enters it on its turn, rolls 1d6; on a 4+ it is removed from play until the end of its next turn, when it reappears in a free space of its choice within Range 10 of the wall (if no space is free, it returns when one becomes free). Neither half is engine-modelled — nothing fires when a character starts its turn in, or enters, a deployed object group's footprint, and no atom removes a combatant from play and restores it later (demands deployed_group_transit_trigger, remove_from_play_until).";
const ADVISORY_DISMISS =
  "BLACKWALL ENDED — by hand: remove the wall's terrain sections from the map, and every character still in blinkspace reappears NOW (RAW p.287: \"When it ends, characters remaining in blinkspace reappear\"). The wall also ends when the Aegis is destroyed, which nothing watches for either — see the Generate Blackwall advisories for the two demands behind this.";

function v3Compendium(): { pack: ReturnType<typeof loadPackFromZip>; compendium: Compendium } {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  return { pack, compendium: new Compendium([pack]) };
}

/**
 * Spawn a REAL tier-1 Aegis off the purchased v3 fixture. Blackwall is an OPTIONAL feature (no
 * `base: true` in the fixture), so it only rides along when the GM picks it — `withBlackwall: false`
 * is the honest "this Aegis didn't take it" carrier, used as a negative.
 */
function spawnRealAegis(combatantId: string, withBlackwall = true, overlay?: LoadedOverlay): Combatant {
  const { pack, compendium } = v3Compendium();
  const aegis = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis");
  if (!aegis) throw new Error("npcc_aegis not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: aegis,
    tier: 1,
    compendium,
    ...(withBlackwall ? { optionalFeatureIds: [ENTITY_ID] } : {}),
    ...(overlay ? { overlay } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_aegis: ${r.error}`);
  return { ...r.value, pos: { grid: "square", x: 10, y: 10 } };
}

describe("npcf_ha_blackwall_system_aegis — the GM-adjudicated blinkspace wall (advisory-only, loudly)", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as TWO action clauses — a Full generate (Limited 1) carrying both advisories, and a Quick dismiss", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "full",
          limitedUses: { max: 1 },
          effect: [
            { op: "advisory", message: ADVISORY_WALL },
            { op: "advisory", message: ADVISORY_BLINKSPACE },
          ],
        },
        {
          kind: "action",
          activation: "quick",
          effect: [{ op: "advisory", message: ADVISORY_DISMISS }],
        },
      ],
    });
  });

  test("REGRESSION WITNESS for the authoring choice: a Size-1 deployer can chain at most 8 sections, so a RAW `sectionCount: 10` deploy_object has ZERO legal placements", () => {
    const state = arena(spawnRealAegis("aeg"));
    const firstPicks = (sectionCount: number) =>
      legalDirectedDeployCells({ state, deployerId: "aeg", size: 1, placed: [], remaining: sectionCount - 1 }).length;
    // The sibling `npcf_hardlight_cover_system_aegis` authors sectionCount 3 and is genuinely placeable.
    expect(firstPicks(3)).toBeGreaterThan(0);
    expect(firstPicks(8)).toBeGreaterThan(0);
    // RAW's Line 10 is not — which is why no deploy_object clause is authored on THIS entry.
    expect(firstPicks(9)).toBe(0);
    expect(firstPicks(10)).toBe(0);
  });

  test("reachability: a REAL spawned Aegis that picked the optional feature carries it in base.equippedSystems (never npcFeatureEffectIds — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const aegis = spawnRealAegis("aeg");
    expect(aegis.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(aegis.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const verdict = verifyEntryCarrier({ state: arena(aegis), combatantId: "aeg", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("WRONG VECTOR 1 — an Aegis that did NOT pick this optional feature carries it nowhere, and verifyEntryCarrier REJECTS it", () => {
    const plain = spawnRealAegis("aeg", false);
    expect(plain.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(false);
    expect(plain.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const verdict = verifyEntryCarrier({ state: arena(plain), combatantId: "aeg", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe("npc_feature");
  });

  test("WRONG VECTOR 2 — the pristine-carrier red flag: a `pilotEffectIds: [<npc-feature-id>]` fixture is REJECTED, so this entry test cannot be green off a fake carrier", () => {
    const fake = combatant("fake", { pilotEffectIds: [ENTITY_ID] });
    const verdict = verifyEntryCarrier({ state: arena(fake), combatantId: "fake", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    expect(verdict.kind).toBe("npc_feature");
  });

  test("both RAW actions freeze as composite granted affordances off the compendium's own actions[]; the overlay caps Generate alone with Limited 1", () => {
    const mine = (spawnRealAegis("aeg", true, overlay).base.affordances ?? []).filter((a) => a.key.startsWith(ENTITY_ID));
    expect(mine.map((a) => [a.key, a.limited])).toEqual([
      [GENERATE, { max: 1, pool: ENTITY_ID }],
      [DISMISS, undefined],
    ]);
  });

  test("spawned without the overlay, tg_limited 1 caps both actions on one pool", () => {
    const mine = (spawnRealAegis("aeg").base.affordances ?? []).filter((a) => a.key.startsWith(ENTITY_ID));
    expect(mine.map((a) => [a.key, a.limited])).toEqual([
      [GENERATE, { max: 1, pool: ENTITY_ID }],
      [DISMISS, { max: 1, pool: ENTITY_ID }],
    ]);
  });

  test("the bar surfaces both rows with the RAW costs and a ONE-CLICK `self` targeting — never the ten-pick `sites` dead-end an unplaceable deploy_object would have handed the GM", () => {
    const aegis = spawnRealAegis("aeg");
    const { compendium } = v3Compendium();
    const rows = enumerateActions({ combatant: aegis, compendium, overlay, state: arena(aegis) }).filter((r) =>
      r.id.startsWith(ENTITY_ID),
    );
    expect(rows.map((r) => [r.id, r.cost, r.targeting, r.resolvable])).toEqual([
      [GENERATE, "Full", "self", true],
      [DISMISS, "Quick", "self", true],
    ]);
  });

  test("activating :0 (Generate) resolves as a FULL action, emits NO steps, and surfaces BOTH generate advisories verbatim — and NOT the dismiss one", () => {
    const state = arena(spawnRealAegis("aeg"));
    const intent: RequestActivate = { type: "request_activate", actor: "aeg", action: GENERATE };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    expect(intentCost(intent, overlay, state)).toMatchObject({ points: 2, reaction: false, label: "full" });
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual([
      ADVISORY_WALL,
      ADVISORY_BLINKSPACE,
    ]);
  });

  test("activating :1 (Dismiss) resolves as a QUICK action and surfaces ONLY the dismiss advisory — the composite `:N` binds one clause, not the whole entry", () => {
    const state = arena(spawnRealAegis("aeg"));
    const intent: RequestActivate = { type: "request_activate", actor: "aeg", action: DISMISS };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    expect(intentCost(intent, overlay, state)).toMatchObject({ points: 1, reaction: false, label: "quick" });
    expect(r.steps).toEqual([]);
    expect(r.warnings).toEqual([
      ADVISORY_DISMISS,
    ]);
  });

  test("why the two-clause split is load-bearing: the BARE id fires EVERY action clause at once (all three advisories; the cost is the most expensive clause's) — so the compendium's own `actions[]` indices are what keep Generate and Dismiss apart", () => {
    const state = arena(spawnRealAegis("aeg"));
    const intent: RequestActivate = { type: "request_activate", actor: "aeg", action: ENTITY_ID };
    const r = resolvedOrThrow(
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    // The bare id is gated by its most expensive clause (Full).
    expect(intentCost(intent, overlay, state)).toMatchObject({ points: 2, reaction: false, label: "full" });
    expect(r.warnings).toEqual([
      ADVISORY_WALL,
      ADVISORY_BLINKSPACE,
      ADVISORY_DISMISS,
    ]);
  });

  test("control: without the entry in the overlay, activating either row is refused outright — the honest degrade this entry replaces is a hard error, not silence", () => {
    const state = arena(spawnRealAegis("aeg"));
    for (const action of [GENERATE, DISMISS]) {
      const intent: RequestActivate = { type: "request_activate", actor: "aeg", action };
      expect(() =>
        resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
      ).toThrow(/has no overlay action/);
    }
  });
});
