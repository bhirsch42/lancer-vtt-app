/**
 * Entry test — `npcf_hardlight_cover_system_aegis` (Aegis, System, Deployable, Recharge 5+, Shield,
 * Quick Action), Core p.287.
 *
 * RAW (verified by reading `reference/lancer-core-book.txt`, the Aegis OPTIONAL SYSTEMS column):
 * "As a quick action, [rules text omitted]
 *
 * ."
 *
 * **The honest half + three loud gaps.** Mechanized: the deploy itself, and ONLY the deploy — three
 * player-picked, chain-adjacent Size-1 `kind: "deployable"` sections at the DEPLOYABLE tag's own
 * 10 HP / 5 Evasion (Core p.106), each contributing `blocksMovement`/`blocksSight`/`cover: "hard"`
 * through the object-contributions seam.
 *
 * **NO RECALL — and that is the point of the first two tests below.** An earlier version of this entry
 * wore `ms_pattern_a_jericho_deployable_cover`'s `if{object_group_deployed → recall_object, else →
 * deploy_object}` toggle. That was an invented capability. RAW p.287 is three sentences and none of
 * them ends the wall (HA Blackwall, two entries down the same column, DOES print "[rules text omitted]
 * " — the book says so when it means it); the v3 fixture's
 * `deployables[0]` carries neither `recall` nor `redeploy` in a schema that has both and uses them
 * (Jericho's is `"recall": "Full", "redeploy": "Quick"`); and `tg_deployable`, this feature's actual
 * tag, has no recall sentence, unlike `tg_drone` which spells one out. The clause is therefore
 * `[deploy_object, advisory]` flat, and a re-activation is `interpretDeployObject`'s own idempotent
 * no-op — pinned as behaviour, not just as shape.
 *
 * NOT mechanized, and named verbatim in the `advisory` that rides alongside the deploy (Rebound's
 * own pin — an advisory belongs beside the mechanized half it narrates):
 *   1. the wall's immunity to damage and effects (`deployed_object_immunity`) — the sections spawn
 *      as ordinary destroyable objects, pinned below by a REAL attack that damages one;
 *   2. the Resistance-to-Line/Blast/Burst/Cone grant to covered characters
 *      (`cover_conditioned_aoe_resistance`);
 * Recharge 5+ is enforced (`npc-gaps` 1.2): `spawnNpc` freezes the deploy affordance off
 * `deployables[0]` with the feature's `tg_recharge`, pinned below against a real spawn.
 * The authoring history of each is in git at `4a83ea50`.
 *
 * **Reachability.** `type: "System"` in the purchased v3 fixture, and NOT `base: true` — so a real
 * carrier is a tier-1 `npcc_aegis` spawned with `optionalFeatureIds: [ENTITY_ID]`, which lands the
 * feature in `base.equippedSystems` (never `npcFeatureEffectIds` — the double-gather exclusion
 * Prowl's entry test pins). The activate affordance `npcf_hardlight_cover_system_aegis:0` is the
 * spawn-frozen deploy affordance: the feature has zero `actions[]`, so its one `deployables[]`
 * entry takes index 0.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  squareCell,
  type Combatant,
  type DamageStep,
  type DespawnObjectStep,
  type EncounterState,
  type SpawnObjectStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  directedDeployRequirement,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_hardlight_cover_system_aegis";
const AFFORDANCE_ID = `${ENTITY_ID}:0`;
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const ADVISORY =
  "HARDLIGHT COVER SYSTEM: the wall is modelled ONLY as 3 chain-adjacent Size-1 hard-cover sections (10 HP / 5 Evasion each), and once deployed it STAYS deployed — RAW gives this wall no pick-up and no recall (contrast HA Blackwall two entries below it, which \"lasts until the Aegis ends it as a quick action\", and the Jericho cover, whose print says sections \"can be picked up again as a full action\"), so re-activating this system deploys nothing and a GM who wants the wall gone removes the sections by hand. Two printed halves are NOT automated — (1) \"the wall is immune to damage and effects\": deploy_object has no immunity field, so these sections can be shot, Impaired, and destroyed like any object — rule them immune by hand (demand deployed_object_immunity); (2) \"characters that receive this cover gain RESISTANCE to damage from Line, Blast, Burst, and Cone attacks\": no cover-conditioned AoE-Resistance mechanism exists — halve that damage by hand (demand cover_conditioned_aoe_resistance).";

/**
 * Spawn a REAL tier-1 Aegis off the purchased v3 fixture, carrying Hardlight Cover System as the
 * OPTIONAL feature it genuinely is (no `base: true` in the fixture — unlike Defense Net).
 */
function spawnRealAegis(combatantId: string, pos: Combatant["pos"]): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const aegisClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis");
  if (!aegisClass) throw new Error("npcc_aegis not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: aegisClass, tier: 1, compendium, optionalFeatureIds: [ENTITY_ID] });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_aegis: ${r.error}`);
  return { ...r.value, pos };
}

/**
 * Where the Aegis stands, and the three cells the player picks. `(6,4) → (6,5) → (6,6)` is adjacent
 * to the Aegis at `(5,5)` all the way along AND mutually chain-adjacent — a genuine straight LINE 3
 * along its east facing, which is what RAW's `size_special: "Line 3"` describes. (The anchor is
 * `(5,5)` rather than the origin for the same reason Jericho's own flagship test uses it: the
 * directed-deploy wash only offers ON-BOARD cells, so a deployer at `(0,0)` has no legal cell to its
 * west or north at all.)
 */
const ANCHOR = squareCell(5, 5);
const SITES = [squareCell(6, 4), squareCell(6, 5), squareCell(6, 6)];

function activate(state: EncounterState, overlay: Record<string, OverlayEntry>, action = ENTITY_ID) {
  const intent: RequestActivate = { type: "request_activate", actor: "aegis", action, sites: SITES };
  return resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } });
}

function spawnSteps(r: { steps: readonly { op: string }[] }): SpawnObjectStep[] {
  return r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
}
function despawnSteps(r: { steps: readonly { op: string }[] }): DespawnObjectStep[] {
  return r.steps.filter((s): s is DespawnObjectStep => s.op === "despawn_object");
}
function applySteps(state: EncounterState, r: { steps: readonly unknown[] }): EncounterState {
  return unwrap(applyEncounter(state, { type: "apply_resolved", actorId: "gm", steps: r.steps as never, kind: "action" })).state;
}

describe("npcf_hardlight_cover_system_aegis — the 3-section hardlight wall deploys; immunity and AoE-Resistance are loud gaps", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a FLAT quick deploy (sectionCount 3) + the gap advisory — no recall branch, because RAW grants no recall", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_object",
              name: "Hardlight Wall",
              sectionCount: 3,
              kind: "deployable",
              objectProfile: { blocksMovement: true, blocksSight: true, cover: "hard" },
              groupId: "hardlight_wall",
            },
            { op: "advisory", message: ADVISORY },
          ],
        },
      ],
    });
  });

  test("NO INVENTED RECALL, structurally: the shipped entry mentions no recall/pick-up op anywhere", () => {
    // Belt to the deep-equal's braces. `recall_object` + its `object_group_deployed` guard are the
    // only ops that could hand the Aegis a take-back RAW never printed; neither may appear here, in
    // any nesting. (The advisory's prose *says* "recall" in English — assert against the ops.)
    const ops = JSON.stringify(shipped.effects).match(/"op":"[a-z_]+"/g) ?? [];
    expect(ops).not.toContain('"op":"recall_object"');
    expect(ops).not.toContain('"op":"object_group_deployed"');
    expect(ops).toEqual(['"op":"deploy_object"', '"op":"advisory"']);
  });

  test("reachability: a REAL tier-1 Aegis taking this OPTIONAL feature carries it in base.equippedSystems (never npcFeatureEffectIds), and verifyEntryCarrier ACCEPTS it", () => {
    const aegis = spawnRealAegis("aegis", ANCHOR);
    expect(aegis.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(aegis.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    // The fixture's Recharge 5 tag really is frozen onto the equipped-system record...
    const frozen = aegis.base.equippedSystems?.find((s) => s.id === ENTITY_ID);
    expect(frozen?.tags?.some((t) => t.id === "tg_recharge" && t.val === 5)).toBe(true);
    const verdict = verifyEntryCarrier({ state: arena(aegis), combatantId: "aegis", entryId: ENTITY_ID });
    expect(verdict).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("control: an Aegis spawned WITHOUT the optional feature does not carry it at all (it is not a base feature — Defense Net is)", () => {
    const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
    const compendium = new Compendium([pack]);
    const aegisClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis")!;
    const bare = unwrapSpawn(spawnNpc({ combatantId: "aegis", npcClass: aegisClass, tier: 1, compendium }));
    expect(bare.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(bare.base.equippedSystems?.some((s) => s.id === "npcf_defense_net_aegis")).toBe(true);
  });

  test("Recharge 5+ rides the spawn-frozen deploy affordance (:0, off deployables[0]), beside Defense Net's own Recharge 4 records", () => {
    const aegis = spawnRealAegis("aegis", ANCHOR);
    const recharge = Object.fromEntries((aegis.base.affordances ?? []).map((a) => [a.key, a.recharge]));
    expect(recharge).toEqual({ "npcf_defense_net_aegis:0": 4, "npcf_defense_net_aegis:1": 4, [AFFORDANCE_ID]: 5 });
  });

  test("the directed-deploy pick shape the room gate/browser wash read off this clause is 3 Size-1 cells", () => {
    expect(directedDeployRequirement({ ownerId: "aegis", id: ENTITY_ID, overlay })).toEqual({ count: 3, size: 1 });
  });

  describe("the wall goes up once and stays up, through the REAL activate path", () => {
    test("first activation: DEPLOYS 3 deployable sections (10 HP / 5 Evasion / hard cover, sight- and movement-blocking) in a Line 3 adjacent to the Aegis, and fires the gap advisory VERBATIM", () => {
      const state = arena(spawnRealAegis("aegis", ANCHOR));
      const r = resolvedOrThrow(activate(state, overlay));
      const spawned = spawnSteps(r);
      expect(spawned).toHaveLength(3);
      expect(despawnSteps(r)).toHaveLength(0);
      for (const s of spawned) {
        expect(s.combatant.kind).toBe("deployable");
        expect(s.combatant.name).toMatch(/^Hardlight Wall/); // `spawnObjectGroup` numbers the sections: "Hardlight Wall (1/3)".
        expect(s.combatant.base.maxHp).toBe(10); // DEPLOYABLE tag default, Core p.106 — 10 HP per SIZE.
        expect(s.combatant.base.evasion).toBe(5); // …and 5 EVASION.
        expect(s.combatant.base.size).toBe(1);
        expect(s.combatant.base.objectProfile).toEqual({ blocksMovement: true, blocksSight: true, cover: "hard" });
      }
      // Placed exactly where the player picked: the straight Line 3 along the Aegis's east facing.
      expect(spawned.map((s) => s.combatant.pos)).toEqual(SITES);
      expect(new Set(spawned.map((s) => s.combatant.id))).toEqual(
        new Set(["aegis:hardlight_wall:0", "aegis:hardlight_wall:1", "aegis:hardlight_wall:2"]),
      );
      // Every section adjacent to the Aegis at (5,5), and each consecutive pair adjacent.
      const cells = spawned.map((s) => s.combatant.pos as { x: number; y: number });
      for (const p of cells) expect(Math.max(Math.abs(p.x - 5), Math.abs(p.y - 5))).toBe(1);
      for (let i = 1; i < cells.length; i++) {
        expect(Math.max(Math.abs(cells[i]!.x - cells[i - 1]!.x), Math.abs(cells[i]!.y - cells[i - 1]!.y))).toBe(1);
      }
      // The honest half, loudly: the advisory names both unmodelled halves and the fact that the
      // wall cannot be taken back.
      expect(r.warnings).toContain(ADVISORY);
    });

    test("the COMPOSITE affordance id the bar actually mints (…:0) resolves to the same clause as the bare id", () => {
      const state = arena(spawnRealAegis("aegis", ANCHOR));
      const r = resolvedOrThrow(activate(state, overlay, AFFORDANCE_ID));
      expect(spawnSteps(r)).toHaveLength(3);
      expect(r.warnings).toContain(ADVISORY);
    });

    test("NO RECALL, behaviourally: a second activation with the wall standing despawns NOTHING — all three sections stay exactly where they were", () => {
      let state = arena(spawnRealAegis("aegis", ANCHOR));
      state = applySteps(state, resolvedOrThrow(activate(state, overlay)));
      const standing = Object.keys(state.combatants).sort();
      expect(standing).toEqual(["aegis", "aegis:hardlight_wall:0", "aegis:hardlight_wall:1", "aegis:hardlight_wall:2"]);
      const before = standing.map((id) => state.combatants[id]!.pos);

      // Re-activating is `interpretDeployObject`'s documented idempotent no-op (the group's first
      // section id is already live): no new sections, and — the arm that matters — NO despawn. If a
      // `recall_object` branch were ever authored back in, this is where it would light up red.
      const again = resolvedOrThrow(activate(state, overlay));
      expect(despawnSteps(again)).toHaveLength(0);
      expect(spawnSteps(again)).toHaveLength(0);
      expect(again.steps).toHaveLength(0);

      expect(Object.keys(state.combatants).sort()).toEqual(standing);
      expect(standing.map((id) => state.combatants[id]!.pos)).toEqual(before);
    });

    test("NO RECALL, at the seam the room gate reads: the clause offers exactly one activate row, and it is a deploy — there is no take-down affordance to click", () => {
      // The pick shape is unconditional: a deploy every time, never a 0-pick recall.
      expect(directedDeployRequirement({ ownerId: "aegis", id: ENTITY_ID, overlay })).toEqual({ count: 3, size: 1 });
      let state = arena(spawnRealAegis("aegis", ANCHOR));
      state = applySteps(state, resolvedOrThrow(activate(state, overlay)));
      expect(directedDeployRequirement({ ownerId: "aegis", id: ENTITY_ID, overlay })).toEqual({ count: 3, size: 1 });
    });
  });

  test("GAPS 1+2 PINNED, not faked: a deployed section is an ORDINARY object — a real attack damages it, and nothing on it carries immunity or an AoE Resistance grant", () => {
    let state = arena(spawnRealAegis("aegis", ANCHOR));
    state = applySteps(state, resolvedOrThrow(activate(state, overlay)));
    const wallId = "aegis:hardlight_wall:1";
    const wall = state.combatants[wallId]!;
    // Nothing anywhere on the spawned section expresses RAW's "immune to damage and effects" or the
    // Resistance grant — the fixture's own `deployables[0].add_resist` is inert display data (Trap 3).
    expect(JSON.stringify(wall)).not.toMatch(/immun|resist/i);
    expect(wall.current.hp).toBe(10);

    // A hostile adjacent to the wall shoots it, for real.
    const shooter: Combatant = {
      id: "pc",
      kind: "mech",
      name: "pc",
      base: {
        allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 10,
        weapons: [{ id: "mw_test_rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "range", val: 10 }], ap: false, overkill: false, reliable: 0 }],
      },
      current: { hp: 20, heat: 0 },
      statuses: [],
      pos: squareCell(7, 5),
    };
    state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: shooter })).state;
    const intent: RequestAttack = { type: "request_attack", attacker: "pc", target: { kind: "unit", id: wallId }, accuracy: 0 };
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([15, 5, 5, 5, 5, 5])), actorId: "authority", effects: { interactive: false, overlay } }));
    const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
    expect(damage).toBeDefined();
    expect(damage!.final).toBeGreaterThan(0); // RAW says immune. The engine says 5. That is the gap.
    const applied = applyEncounter(state, r.command);
    expect(unwrap(applied).state.combatants[wallId]!.current.hp).toBeLessThan(10);
  });

  test("control: without the entry in the overlay, activating is refused outright — no phantom wall", () => {
    const state = arena(spawnRealAegis("aegis", ANCHOR));
    const intent: RequestActivate = { type: "request_activate", actor: "aegis", action: ENTITY_ID, sites: SITES };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);
  });

  test("control: activating with NO picked sites deploys nothing — an honest no-op, never an auto-placed wall", () => {
    const state = arena(spawnRealAegis("aegis", ANCHOR));
    const intent: RequestActivate = { type: "request_activate", actor: "aegis", action: ENTITY_ID };
    const r = resolvedOrThrow(resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }));
    expect(spawnSteps(r)).toHaveLength(0);
    expect(r.warnings.some((w) => w.includes("deploy_object"))).toBe(true);
  });
});

function unwrapSpawn(r: ReturnType<typeof spawnNpc>): Combatant {
  if (!r.ok) throw new Error(r.error);
  return r.value;
}
