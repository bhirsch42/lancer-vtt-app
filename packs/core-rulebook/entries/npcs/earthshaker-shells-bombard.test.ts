/**
 * Entry test — `npcf_earthshaker_shells_bombard` (Bombard, System, Recharge 6+, Free Action), Core p.294.
 *
 * See the entry module's doc comment for the full authoring writeup. RAW: "[rules text omitted]
 *
 *
 *
 * )."
 *
 * The entry is TWO clauses on one overlay entry (one file, because the marker's consuming half is
 * carried by the SAME System the free action hangs off — the Bombard's `equippedSystems` gather):
 *
 *   - `effects[0]`, `kind: "action"`, `activation: "free"` — plants the `Earthshaker Loaded`
 *     marker. This is the clause the frozen affordance `npcf_earthshaker_shells_bombard:0`
 *     resolves to, and the one the Recharge 6+ gate hangs on (`decisions/0176`).
 *   - `effects[1]`, `kind: "triggered"`, `on: "attack"` — the shell itself, gated on the marker
 *     AND on `match.actionId: "npcf_bombard_cannon_bombard"` so it fires only for a Bombard
 *     Cannon attack, never any other attack the Bombard makes.
 *
 * **Why the shell fires at `phase: "declared"`, not on hit** — the two facts this test pins that
 * a hit-phase clause would get wrong:
 *   1. RAW's saves are "In addition to any damage" against "the targeted space" — they land
 *      whether the shot hits or misses. `phase: "declared"` is the only attack-family fire point
 *      that runs before the roll.
 *   2. The Bombard Cannon is **Blast 2**, so `resolveAreaAttack` calls `resolveSingleTarget` —
 *      and therefore `fireHitTriggers` — ONCE PER CAUGHT TARGET. A hit-phase clause would re-roll
 *      the whole Burst-3 save sweep once for every character the blast happened to catch.
 *      `fireAttackDeclared` runs exactly once per declaration (`resolve()`'s own choke point), so
 *      the sweep resolves once. The `fires exactly once` test below is what holds this. Measured
 *      by red-witness: authoring the same clause as `match: { hit: true }` instead turns this
 *      fixture's shot into **7 saves rather than 3**, two advisories, two marker consumptions, and
 *      sweeps `out` — a bystander at range 4 from the targeted space — because each sub-resolution
 *      re-centres the template on its own caught target instead of on the aimed space.
 *
 * **Why the selector says `origin: "site"`, and the two aim modes both pinned below.** `site` is
 * the area template's anchor — `blastOrigin`: the AIMED CELL for a `{kind:"cell"}` target, the
 * named unit's own cell for a `{kind:"unit"}` one — which is exactly RAW's "the targeted space".
 * The entry was first authored `origin: "target"` (the declared fire carried no `site` then), and
 * review measured what that did to a cell-aimed shot: `origin: "target"` resolves through the
 * bus's `fire.primaryTarget ?? h.source` fallback, and `primaryTarget` is set only for a
 * `{kind:"unit"}` target, so a cell-aimed shell SILENTLY re-centred the whole Burst-3 sweep on the
 * BOMBARD ITSELF — no warning, because the fallback binds a real placed combatant. `resolve()` now
 * hoists the template anchor above the declared fire (`DeclaredFireArgs.declaredSite` →
 * `FireContext.site`, the same hoist `areaAttack` already had), so `origin: "site"` is
 * target-kind-blind and correct for both. THE CELL-TARGET TEST BELOW IS THE PIN: revert the engine
 * hoist or the selector and it goes red naming the wrong swept characters.
 *
 * **Real carrier, not an injection.** `npcf_earthshaker_shells_bombard` is `type: "System"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Bombard carries it in `base.equippedSystems` (never
 * `base.npcFeatureEffectIds` — Q1's double-gather exclusion), which is both the vector
 * `gatherSystemHandlers` reads at the declared fire and the vector `verifyEntryCarrier`'s
 * `npc_feature` arm accepts. Every Bombard here is spawned off the purchased fixture; nothing is
 * hand-built but the plain hostile mechs standing in the blast.
 *
 * **The hard-cover half is now mechanized (Phase 18.1b)**: the same clause also authors a
 * `deploy_object` with `within: { shape: "disk", size: 3, origin: "site" }` and `repeatable:
 * true`, placing two Size 1 hard-cover segments in free spaces the GM picks (via `--site`/
 * `RequestAttack.sites`) anywhere inside the SAME Burst-3-of-the-targeted-space area the save
 * sweep above uses. Placement is REQUIRED (Open fork F6, no decline): given no site or an illegal
 * one, this test's non-interactive `resolve()` calls record an honest no-op with a warning and
 * place nothing — the interactive halt-on-prompt path is `backend/src/npcEarthshakerCoverSegments.
 * integration.test.ts`'s job, not this test's (it drives a real `EncounterRoom` end to end). See
 * the entry module's doc comment for the two engine blockers 18.1a closed (`attack_directed_deploy_sites`,
 * retired).
 *
 * **Bumps `mapRadius` to 20 on the fixture's board.** The default `emptyEncounter` map radius (8)
 * is smaller than `tgt`'s distance from the hex origin (10), so most of Burst 3 around `tgt` falls
 * OUTSIDE the default board and `legalAreaDeployCells` (which walls placement to in-bounds cells)
 * would offer only 4 of the area's 34 free cells — true of this fixture's positions from the start,
 * just never exercised until a clause actually placed something in it. Widening the board is the
 * fix, not moving the fixture; the positions are otherwise load-bearing for the range-3/4 boundary
 * tests above.
 *
 * Needs live hex geometry (the Burst-3 `for_each` and the weapon's own Blast 2 both read real
 * cells), so this file carries its own hex-placed helpers rather than the shared
 * `_helpers/test-helpers.ts` `arena()` (square grid, no positions) — mirroring
 * `npcf_siege_armor_bombard`'s entry test, the other Bombard entry.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  weaponInstanceKey,
  type Combatant,
  type EncounterState,
  type SaveStep,
  type SpawnObjectStep,
  type StatusAddStep,
  type StatusRemoveStep,
} from "@lancer-vtt/domain";
import {
  checkGrantedActionLegality,
  diceInputSource,
  intentCost,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_earthshaker_shells_bombard";
const AFFORDANCE = `${ENTITY_ID}:0`;
const MARKER = "Earthshaker Loaded";
const CANNON = "npcf_bombard_cannon_bombard";
const REPEATER = "npcf_repeater_cannon_bombard";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** Spawn a REAL Bombard (tier 1) off the purchased v3 fixture — never a synthetic stand-in. */
function spawnRealBombard(combatantId: string, optionalFeatureIds: string[] = []): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const bombardClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bombard");
  if (!bombardClass) throw new Error("npcc_bombard not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: bombardClass, tier: 1, compendium, optionalFeatureIds });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_bombard: ${r.error}`);
  return r.value;
}

/** A bare hostile (pc-side) mech with no weapons and no HASE — save bonus 0, evasion 0 (always hit). */
function hostileMech(id: string, pos: Combatant["pos"]): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0 },
    current: { hp: 20, heat: 0 },
    statuses: [],
    pos,
  };
}

function hexArena(...cs: Combatant[]): EncounterState {
  // mapRadius widened from the default 8 to 20 — see the file header's note on why the default
  // board clips most of Burst 3 around `tgt` (10 spaces from the hex origin).
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-hex"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * The standing fixture. The Bombard sits at the hex origin; the aimed target `tgt` is 10 spaces
 * out, well past its own Blast 2 and past Burst 3, so the Bombard never catches its own shell.
 * The three bystanders straddle the Burst-3 boundary measured from `tgt`:
 *
 *   `adj` at 1 — inside Burst 3 AND inside the cannon's own Blast 2 (saves AND is shot at)
 *   `rim` at 3 — inside Burst 3, OUTSIDE Blast 2 (saves only — the two areas are different sizes)
 *   `out` at 4 — outside both ("within Burst 3" is inclusive of 3 and excludes 4)
 *
 * Enumeration order is by combatant id ascending (`enumerateArea`), so the caught set resolves
 * `adj`, `rim`, `tgt` — which is the order the scripted save dice below are consumed in.
 */
function fixture(bombard: Combatant, bombardPos = hexCell(0, 0, 0)): EncounterState {
  return hexArena(
    { ...bombard, pos: bombardPos },
    hostileMech("tgt", hexCell(10, 0, -10)),
    hostileMech("adj", hexCell(11, 0, -11)),
    hostileMech("rim", hexCell(13, 0, -13)),
    hostileMech("out", hexCell(14, 0, -14)),
  );
}

const ACTIVATE: RequestActivate = { type: "request_activate", actor: "bombard", action: AFFORDANCE };
const CANNON_SHOT: RequestAttack = { type: "request_attack", attacker: "bombard", target: { kind: "unit", id: "tgt" }, accuracy: 0 };

/** The debris' authored profile: hard cover that does NOT block line of sight (not Jericho's `blocksSight`). */
const HARD_COVER = { blocksMovement: true, cover: "hard" } as const;
/**
 * Two free cells inside Burst 3 of `tgt` (hex(10,0,-10)) AND inside the widened `mapRadius: 20`
 * board — computed against `legalAreaDeployCells` on the standing fixture, not guessed.
 */
const DEBRIS_SITES = [hexCell(7, 0, -7), hexCell(7, 1, -8)];

/**
 * The scripted draw order for a Bombard Cannon shot, measured against the real resolver (not
 * assumed): the Blast 2 fan-out catches `adj` and `tgt` and each draws a d20 to-hit followed by
 * one d6 off the shared pool, so an UNLOADED shot is four draws.
 */
const UNLOADED_DICE = [10, 3, 10, 3];
/**
 * A LOADED shot prefixes three d20 HULL saves — `adj`, `rim`, `tgt` in `enumerateArea`'s
 * id-ascending order — ahead of exactly the same four draws, because the shell's whole sweep
 * resolves ONCE at the declared phase, before the fan-out spends a single die.
 * `1` fails against the Bombard's save target of 11; `20` passes.
 */
const LOADED_DICE = [1, 20, 1, ...UNLOADED_DICE];

describe("npcf_earthshaker_shells_bombard — a Recharge 6+ free action loads the shell; the next Bombard Cannon attack sweeps Burst 3 for HULL-or-Prone", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  test("the shipped overlay entry schema-validates as a free action planting the marker + a declared-phase, cannon-scoped shell clause", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "action",
          activation: "free",
          effect: [
            { op: "add_status", status: MARKER, target: "self", until: { kind: "turn", edge: "end", who: "source" } },
          ],
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared", actionId: CANNON },
          condition: { op: "has_status", status: MARKER, who: "self" },
          effect: [
            {
              op: "for_each",
              in: { shape: "disk", size: 3, origin: "site", select: "character" },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "hull",
                  cause: "prone",
                  actor: "target",
                  on_fail: [{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }],
                },
              ],
            },
            {
              op: "deploy_object",
              name: "Debris",
              sectionCount: 2,
              kind: "object",
              armor: 0,
              objectProfile: HARD_COVER,
              groupId: "earthshaker_debris",
              within: { shape: "disk", size: 3, origin: "site" },
              repeatable: true,
            },
            { op: "remove_status", status: MARKER, target: "self" },
          ],
        },
      ],
    });
  });

  test("reachability convention: a REAL spawned Bombard carries the feature in base.equippedSystems (never npcFeatureEffectIds — the double-gather exclusion), and verifyEntryCarrier ACCEPTS it", () => {
    const bombard = spawnRealBombard("bombard");
    expect(bombard.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBe(true);
    expect(bombard.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    const state = fixture(bombard);
    expect(verifyEntryCarrier({ state, combatantId: "bombard", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the Recharge 6+ gate rides the frozen affordance RECORD, not a deleted actionRecharge map (decisions/0176)", () => {
    const bombard = spawnRealBombard("bombard");
    expect(bombard.base.affordances).toEqual([
      { key: AFFORDANCE, source: { kind: "granted", itemId: ENTITY_ID, index: 0 }, recharge: 6, name: "Earthshaker Shells" },
    ]);
  });

  test("negative baseline: a fresh Bombard carries no marker, and firing the cannon UNLOADED sweeps nobody and narrates nothing", () => {
    const state = fixture(spawnRealBombard("bombard"));
    expect(state.combatants.bombard!.statuses).toEqual([]);
    const r = resolvedOrThrow(
      resolve({ state, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(UNLOADED_DICE)), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "save")).toEqual([]);
    expect(r.steps.filter((s) => s.op === "status_add")).toEqual([]);
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false); // unloaded: the deploy clause never fires either.
  });

  test("the free action plants the marker and discharges the affordance — one activation, one status, one discharge_set on the record's own key", () => {
    const state = fixture(spawnRealBombard("bombard"));
    const r = resolvedOrThrow(
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    expect(r.steps).toEqual([
      { op: "status_add", target: "bombard", status: MARKER, expiry: { kind: "turn", edge: "end", who: "source" }, appliedTurn: 0, source: "bombard" },
      { op: "discharge_set", target: "bombard", key: AFFORDANCE, discharged: true },
    ]);
    expect(intentCost(ACTIVATE, overlay, state)).toMatchObject({ points: 0, reaction: false, label: "free" });

    const loaded = unwrap(applyEncounter(state, r.command)).state;
    expect(loaded.combatants.bombard!.statuses.map((s) => s.name)).toEqual([MARKER]);
    expect(loaded.combatants.bombard!.current.affordanceState).toEqual({ [AFFORDANCE]: { discharged: true } });
  });

  test("the Recharge 6+ gate bites: a second activation before the start-of-turn recharge roll is refused pre-dice", () => {
    const state = fixture(spawnRealBombard("bombard"));
    const first = resolvedOrThrow(
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const loaded = unwrap(applyEncounter(state, first.command)).state;

    expect(checkGrantedActionLegality({ state, actor: "bombard", action: AFFORDANCE, overlay }).ok).toBe(true);
    const after = checkGrantedActionLegality({ state: loaded, actor: "bombard", action: AFFORDANCE, overlay });
    expect(after.ok).toBe(false);
    expect(after.ok === false ? after.error : "").toContain("discharged (Recharge 6+)");
  });

  test("LOADED: the Bombard Cannon shot sweeps Burst 3 of the targeted space — every character at range ≤3 saves, a failure lands Prone, range 4 is untouched", () => {
    const state = fixture(spawnRealBombard("bombard"));
    const planted = resolvedOrThrow(
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const loaded = unwrap(applyEncounter(state, planted.command)).state;

    // Save d20s in enumeration (id-ascending) order: adj=1 fail, rim=20 pass, tgt=1 fail.
    // Then the Blast-2 fan-out's to-hits, in id order: adj=10, tgt=10 (evasion 0 ⇒ both hit).
    const r = resolvedOrThrow(
      resolve({
        state: loaded,
        intent: { ...CANNON_SHOT, sites: DEBRIS_SITES },
        input: diceInputSource(scriptedDiceSource(LOADED_DICE)),
        actorId: "authority",
        effects: { interactive: false, overlay },
      }),
    );

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves.map((s) => s.actor)).toEqual(["adj", "rim", "tgt"]); // `out` (range 4) is NOT swept; nor is the Bombard (range 10).
    expect(saves.every((s) => s.against === "hull")).toBe(true);
    // RAW's DC is the Bombard's OWN frozen save target — 11 at tier 1, 13/16 at tiers 2/3 — never
    // a hand-authored literal (`decisions/0163`; a literal would freeze one tier's number into an
    // entry every tier shares). This entry was authored while `fireAttackDeclared` was the one
    // fire site that never set `defaultSaveDc`, so every declared-phase `force_save` in the corpus
    // fell back to the interpreter's flat 10 — one point too easy here at tier 1, six at tier 3.
    // That one line now matches the three sites that always had it (`resolveActivate` and both
    // resolved attack fires), and these two assertions are deliberately written as
    // dc === saveTarget so a regression at EITHER end goes red.
    expect(state.combatants.bombard!.base.saveTarget).toBe(11);
    expect(saves.every((s) => s.dc === state.combatants.bombard!.base.saveTarget)).toBe(true);
    expect(saves.map((s) => s.result)).toEqual(["fail", "pass", "fail"]);

    const prone = r.steps.filter((s): s is StatusAddStep => s.op === "status_add" && s.status === "Prone");
    expect(prone.map((s) => s.target)).toEqual(["adj", "tgt"]); // only the two that FAILED.
    expect(prone.every((s) => s.expiry?.kind === "until_removed")).toBe(true);

    // The marker is CONSUMED by the shot it was loaded for.
    const removed = r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove");
    expect(removed.map((s) => [s.target, s.status])).toEqual([["bombard", MARKER]]);

    // The debris/hard-cover half is REAL now (Phase 18.1b): two Size 1 sections spawn at the
    // GM-chosen sites, hard cover and no longer a narrated advisory.
    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(2);
    expect(spawned.map((s) => s.combatant.pos)).toEqual(DEBRIS_SITES);
    for (const seg of spawned) {
      expect(seg.combatant.kind).toBe("object");
      expect(seg.combatant.base.size).toBe(1);
      expect(seg.combatant.base.objectProfile).toEqual(HARD_COVER);
    }
    expect(r.warnings.some((w) => w.includes("recorded as a no-op"))).toBe(false);

    const applied = unwrap(applyEncounter(loaded, r.command)).state;
    expect(applied.combatants.adj!.statuses.map((s) => s.name)).toContain("Prone");
    expect(applied.combatants.tgt!.statuses.map((s) => s.name)).toContain("Prone");
    expect(applied.combatants.rim!.statuses).toEqual([]);
    expect(applied.combatants.out!.statuses).toEqual([]);
    expect(applied.combatants.bombard!.statuses).toEqual([]); // marker spent
    expect(applied.combatants["bombard:earthshaker_debris:0:0"]!.pos).toEqual(DEBRIS_SITES[0]);
    expect(applied.combatants["bombard:earthshaker_debris:0:1"]!.pos).toEqual(DEBRIS_SITES[1]);
  });

  test("AIMED AT A BARE CELL (RAW's primary Blast mode): the sweep centres on the TARGETED SPACE, not on the Bombard — the same three characters save, and a bystander 2 spaces from the Bombard does not", () => {
    // **This arm exists because the entry shipped a real, silent, table-visible defect for one
    // review cycle.** Core p.64: a BLAST "affects characters within a
    // radius of X spaces, drawn from a POINT within range" — so aiming at a SPACE is this weapon's
    // primary firing mode, and both the frontend cell-click and `lvtt encounter attack` construct
    // `{ kind: "cell" }` targets. With the clause's selector on `origin: "target"`, that resolved
    // through the trigger bus's `fire.primaryTarget ?? h.source` fallback, and `fireAttackDeclared`
    // sets `primaryTarget` ONLY for a `{ kind: "unit" }` target — so the whole Burst-3 sweep
    // silently re-centred on the BOMBARD'S OWN CELL. Measured on this exact fixture before the
    // fix: `bombard` saved against its own shell fired 10 spaces away, `nearBomb` (2 from the
    // Bombard, 8 from the impact) was knocked Prone, `adj`/`rim`/`tgt` — the characters actually
    // standing at the impact — were never swept, and NO warning was emitted, because the fallback
    // binds a real placed combatant. `origin: "site"` + `resolve()`'s declared-site hoist is the
    // fix; this test is what keeps it fixed.
    const withBystander = hexArena(
      { ...spawnRealBombard("bombard"), pos: hexCell(0, 0, 0) },
      hostileMech("tgt", hexCell(10, 0, -10)),
      hostileMech("adj", hexCell(11, 0, -11)),
      hostileMech("rim", hexCell(13, 0, -13)),
      hostileMech("out", hexCell(14, 0, -14)),
      hostileMech("nearBomb", hexCell(2, 0, -2)), // 2 from the BOMBARD, 8 from the impact.
    );
    const planted = resolvedOrThrow(
      resolveActivate({ state: withBystander, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const loaded = unwrap(applyEncounter(withBystander, planted.command)).state;

    // The SAME space `tgt` occupies, named as a bare cell rather than as a unit. `sites` rides
    // along too — the deploy clause's `within.origin: "site"` needs the SAME declared-site hoist
    // as the save sweep, so a cell-aimed shot is the other aim mode that could silently
    // mis-anchor placement.
    const cellShot: RequestAttack = { ...CANNON_SHOT, target: { kind: "cell", cell: hexCell(10, 0, -10) }, sites: DEBRIS_SITES };
    const r = resolvedOrThrow(
      resolve({ state: loaded, intent: cellShot, input: diceInputSource(scriptedDiceSource(LOADED_DICE)), actorId: "authority", effects: { interactive: false, overlay } }),
    );

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    // Byte-for-byte the unit-targeted sweep: the two aim modes agree because `blastOrigin` answers
    // the same cell for both. The Bombard and `nearBomb` are the discriminators — both are inside
    // Burst 3 of the BOMBARD and outside Burst 3 of the impact, so a mis-centred sweep names them.
    expect(saves.map((s) => s.actor)).toEqual(["adj", "rim", "tgt"]);
    expect(saves.map((s) => s.actor)).not.toContain("bombard");
    expect(saves.map((s) => s.actor)).not.toContain("nearBomb");
    expect(saves.every((s) => s.dc === loaded.combatants.bombard!.base.saveTarget)).toBe(true);

    const applied = unwrap(applyEncounter(loaded, r.command)).state;
    expect(applied.combatants.adj!.statuses.map((s) => s.name)).toContain("Prone");
    expect(applied.combatants.tgt!.statuses.map((s) => s.name)).toContain("Prone");
    expect(applied.combatants.nearBomb!.statuses).toEqual([]);
    expect(applied.combatants.bombard!.statuses).toEqual([]); // marker spent, and it never saved.

    // Not the "loud degrade" path either — the anchor RESOLVED, so `enumerateArea` never warns.
    expect(r.warnings.some((w) => w.includes("could not resolve origin"))).toBe(false);

    // The deploy clause's `within.origin: "site"` resolves off the SAME hoisted anchor, so it
    // places at the impact too — not at the Bombard's own cell.
    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned.map((s) => s.combatant.pos)).toEqual(DEBRIS_SITES);
  });

  test("fires exactly ONCE per declaration, not once per blast-caught target — the Blast-2 fan-out resolves two sub-attacks but only three saves total", () => {
    const state = fixture(spawnRealBombard("bombard"));
    const planted = resolvedOrThrow(
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const loaded = unwrap(applyEncounter(state, planted.command)).state;
    const r = resolvedOrThrow(
      resolve({ state: loaded, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(LOADED_DICE)), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    // Two characters are inside the cannon's own Blast 2 (`adj`, `tgt`) ⇒ two to-hits; the shell's
    // sweep still resolves exactly once (3 saves, 1 deploy attempt, 1 marker removal), which is the
    // whole reason the clause is authored at `phase: "declared"`. No `sites` given here, so the
    // deploy clause's no-op-with-warning degrade fires exactly once too, not once per caught target.
    expect(r.steps.filter((s) => s.op === "to_hit").length).toBe(2);
    expect(r.steps.filter((s) => s.op === "save").length).toBe(3);
    expect(r.steps.filter((s) => s.op === "status_remove").length).toBe(1);
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false);
    expect(r.warnings.filter((w) => w.includes('deploy_object: "Debris"')).length).toBe(1);
  });

  test("scoped to the Bombard CANNON: a loaded Bombard firing its (optional, real) Repeater Cannon fires no shell and keeps the marker", () => {
    // The Repeater is a Cone 5 off the Bombard itself, so this one test stands the Bombard 2
    // spaces from `tgt` (rather than the standing fixture's 10) — otherwise the cone reaches
    // nobody and the test would pass vacuously on an empty resolution.
    const state = fixture(spawnRealBombard("bombard", [REPEATER]), hexCell(8, 0, -8));
    expect(state.combatants.bombard!.base.weapons?.map((w) => w.id)).toEqual([CANNON, REPEATER]);
    const planted = resolvedOrThrow(
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const loaded = unwrap(applyEncounter(state, planted.command)).state;

    // `intent.weapon` is a weapon INSTANCE key (`selectWeapon` matches on `weaponInstanceKey`,
    // not the compendium id) — naming the bare compendium id would silently fall back to
    // `weapons[0]`, i.e. fire the Bombard Cannon and make this test prove nothing.
    const repeater = state.combatants.bombard!.base.weapons!.find((w) => w.id === REPEATER)!;
    const repeaterShot: RequestAttack = { ...CANNON_SHOT, weapon: weaponInstanceKey(repeater), toward: hexCell(10, 0, -10) };
    const r = resolvedOrThrow(
      resolve({ state: loaded, intent: repeaterShot, input: diceInputSource(scriptedDiceSource([10, 10, 10])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(r.steps.filter((s) => s.op === "save")).toEqual([]);
    expect(r.steps.filter((s) => s.op === "status_add")).toEqual([]);
    expect(r.steps.filter((s) => s.op === "status_remove")).toEqual([]);
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false); // scoped off the cannon: the deploy clause never fires either.
    // …and the Repeater attack genuinely RESOLVED (this is not a vacuous empty resolution).
    expect(r.steps.filter((s) => s.op === "to_hit").length).toBeGreaterThan(0);
    const after = unwrap(applyEncounter(loaded, r.command)).state;
    expect(after.combatants.bombard!.statuses.map((s) => s.name)).toEqual([MARKER]); // still loaded.
  });

  test("control: without the entry in the overlay, the marker cannot be planted at all and the same cannon shot sweeps nobody", () => {
    const state = fixture(spawnRealBombard("bombard"));
    expect(() =>
      resolveActivate({ state, intent: ACTIVATE, input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(/has no overlay action/);

    // …and even with the marker hand-stamped on, an overlay without this entry has no clause to fire.
    const hand: EncounterState = {
      ...state,
      combatants: {
        ...state.combatants,
        bombard: { ...state.combatants.bombard!, statuses: [{ name: MARKER, expiry: { kind: "until_removed" } }] },
      },
    };
    const r = resolvedOrThrow(
      resolve({ state: hand, intent: CANNON_SHOT, input: diceInputSource(scriptedDiceSource(UNLOADED_DICE)), actorId: "authority", effects: { interactive: false, overlay: SEED_OVERLAY } }),
    );
    expect(r.steps.filter((s) => s.op === "save")).toEqual([]);
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false); // no entry in the overlay: no clause to fire at all.
  });
});
