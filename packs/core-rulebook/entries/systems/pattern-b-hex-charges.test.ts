/**
 * Entry test — `ms_pattern_b_hex_charges`. Frag Grenade: "Throw a Frag Grenade within Range 5. All
 * characters within a Blast 1 area must pass an Agility save or take 1d6 Explosive damage. On a
 * success, they take half damage." `select: "character"`, as in `pg_frag_grenades`: the blast
 * catches everyone, the thrower's allies and self included. A `quick` action whose `for_each` over
 * a `disk` at the thrown `site` forces each character onto an Agility save, dealing the rolled 1d6
 * explosive in full or halved.
 *
 * Explosive Mine (`deployables[0]`): "All characters within a Burst 1 area must pass an Agility save
 * or take 2d6 Explosive damage. On a success, they take half damage." A second `action` clause
 * after the grenade (`decisions/0123` D3), so the offset mint `:1` selects it: `deploy_mine`,
 * Burst 1, **2d6** explosive, Agility save, half on a pass.
 *
 * **2d6, not lancer-data's structured 3d6: a suspected upstream typo, not a bug to "fix" back.**
 * The structured field disagrees with the record's own `detail` and the printed book;
 * `decisions/0122`'s amendment yields on its three signals (see the module's doc).
 */
import { describe, expect, test } from "bun:test";
import {
  applyEncounter,
  emptyEncounter,
  hexCell,
  type Combatant,
  type EncounterState,
  type SpawnObjectStep,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  resolveActivate,
  ResolveError,
  scriptedDiceSource,
  SEED_OVERLAY,
  type EffectsConfig,
} from "@lancer-vtt/rules";
import type { RequestActivate } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry } from "../_helpers/test-helpers";

/**
 * `agility` is the save ROLL BONUS here, not a stat for flavour: the clause forces an AGILITY
 * save, and a mech rolls the named HASE axis (`decisions/0163` — `:1093`, `:9777`). It used to
 * be a flat `save` field that held the save TARGET and was rolled as the bonus, which is the
 * defect `save-bonus-vs-save-target` deleted; `saveTarget` beside it is the DC this actor
 * IMPOSES when it is the one forcing the save.
 */
type ActorSpec = { id: string; pos: ReturnType<typeof hexCell>; allegiance: "pc" | "npc"; agility: number; saveTarget?: number };

function actor({ id, pos, allegiance, agility, saveTarget }: ActorSpec): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { allegiance, maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, agility, saveTarget, attackBonus: 2, weapons: [] },
    current: { hp: 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let state = emptyEncounter("enc", "Arena", "2d-hex");
  for (const c of cs) state = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return state;
}

describe("ms_pattern_b_hex_charges — thrown Blast 1 Agility save-or-1d6-explosive (half on pass), ALL characters (allies and self included)", () => {
  const shipped = loadEntry("ms_pattern_b_hex_charges");

  test("the shipped entry schema-validates and carries BOTH clauses, grenade FIRST then mine (decisions/0123 D3's ordering convention)", () => {
    expect(shipped).toEqual({
      id: "ms_pattern_b_hex_charges",
      effects: [
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "for_each",
              in: { shape: "disk", size: 1, origin: "site", select: "character" },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "agility",
                  on_fail: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "explosive", target: "target" }],
                  on_pass: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "explosive", half: true, target: "target" }],
                },
              ],
            },
          ],
        },
        {
          kind: "action",
          activation: "quick",
          effect: [
            {
              op: "deploy_mine",
              name: "Explosive Mine",
              burstRadius: 1,
              damage: { count: 2, sides: 6 },
              damageType: "explosive",
              saveAxis: "agility",
              groupId: "hex_mine",
            },
          ],
        },
      ],
    });
  });

  // Addressed as the composite `:0` — the real id `freezeActionIds` mints for the grenade
  // row (`decisions/0117`/`0123`) — rather than the bare entry id, now that this entry
  // carries a second clause and the bare id would return-all (D3's documented fallback for
  // an unindexed lookup). `:0` resolves via `gatherActions`' bare-id-FALLBACK indexing
  // (the overlay map below is still keyed on the bare id, matching how the real merged
  // sidecar is loaded) — see `loader.ts`'s `bareGrantedId`/`gatherActions` doc comment.
  test("firing the grenade row (:0) catches an enemy AND an ally inside Blast 1 (both save-or-take-damage) alongside the thrower's own PC self if in range; a combatant outside Blast 1 is untouched", () => {
    const state = arena(
      actor({ id: "A", pos: hexCell(0, 0, 0), allegiance: "pc", agility: 10, saveTarget: 16 }), // thrower — DC 16
      actor({ id: "ENEMY_FAIL", pos: hexCell(2, 0, -2), allegiance: "npc", agility: 2 }), // in blast, low AGILITY -> fails
      actor({ id: "ENEMY_PASS", pos: hexCell(1, 0, -1), allegiance: "npc", agility: 20 }), // in blast, high AGILITY -> passes, half damage
      actor({ id: "ALLY", pos: hexCell(3, 0, -3), allegiance: "pc", agility: 2 }), // in blast, an ALLY of the thrower — select: character catches it too
      actor({ id: "FAR", pos: hexCell(6, 0, -6), allegiance: "npc", agility: 2 }), // outside Blast 1
    );
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_pattern_b_hex_charges:0", site: hexCell(2, 0, -2) };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, ms_pattern_b_hex_charges: shipped } };
    // for_each fully resolves one target (save -> damage -> hp_delta) before the next, in
    // id order: ALLY (d20=1 fail, d6=4 -> full 4), ENEMY_FAIL (d20=1 fail, d6=6 -> full 6),
    // ENEMY_PASS (d20=20 pass, d6=3 -> half).
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([1, 4, 1, 6, 20, 3])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const saves = r.steps.filter((s) => s.op === "save") as { actor: string; result: string }[];
    expect(saves.map((s) => [s.actor, s.result]).sort()).toEqual([
      ["ALLY", "fail"],
      ["ENEMY_FAIL", "fail"],
      ["ENEMY_PASS", "pass"],
    ]);
    expect(saves.some((s) => s.actor === "FAR")).toBe(false);

    const hpDeltas = r.steps.filter((s) => s.op === "hp_delta") as { target: string; delta: number }[];
    expect(hpDeltas.find((h) => h.target === "ALLY")?.delta).toBe(-4); // full 1d6 (rolled 4) — the thrower's OWN ally, hit by their own grenade
    expect(hpDeltas.find((h) => h.target === "ENEMY_FAIL")?.delta).toBe(-6); // full 1d6 (rolled 6)
    expect(hpDeltas.find((h) => h.target === "ENEMY_PASS")?.delta).toBe(-2); // half of 1d6 (rolled 3)
    expect(hpDeltas.some((h) => h.target === "FAR")).toBe(false);

    // A realistic single-purpose grenade-throw intent (no `sites` picked) never deploys a
    // mine. NOTE: this alone is not a strict `:N`-indexing discriminator — under a
    // return-all regression the leaked `deploy_mine` clause would still no-op here (no
    // `ctx.sites` to place it with). The load-bearing, adversarial-input discriminator
    // (an intent that ALSO supplies a legal `sites` pick, so a leaked clause would
    // actually produce output) lives in `loader.test.ts`'s fixture-tier proof and
    // `deployablesSurfacing.test.ts`'s real-sidecar proof.
    expect(r.steps.some((s) => s.op === "spawn_object")).toBe(false);
  });

  test("firing the mine row (:1) deploys a REAL Explosive Mine — Burst 1, 2d6 explosive (unrolled at deploy), Agility save, unarmed+concealed — and does NOT resolve the grenade's blast", () => {
    const state = arena(actor({ id: "A", pos: hexCell(0, 0, 0), allegiance: "pc", agility: 10, saveTarget: 16 }));
    const intent: RequestActivate = {
      type: "request_activate",
      actor: "A",
      action: "ms_pattern_b_hex_charges:1",
      sites: [hexCell(1, 0, -1)], // adjacent + free — a legal directed-deploy placement (D6)
    };
    const effects: EffectsConfig = { overlay: { ...SEED_OVERLAY, ms_pattern_b_hex_charges: shipped } };
    const r = resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([])), effects });
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);

    const spawned = r.steps.filter((s): s is SpawnObjectStep => s.op === "spawn_object");
    expect(spawned).toHaveLength(1);
    const mine = spawned[0]!.combatant;
    expect(mine.id).toBe("A:hex_mine");
    expect(mine.pos).toEqual(hexCell(1, 0, -1));
    expect(mine.concealed).toBe(true);
    expect(mine.mineProfile).toMatchObject({
      burstRadius: 1,
      damage: { count: 2, sides: 6 }, // unrolled — the roll happens at DETONATION, not deploy
      damageType: "explosive",
      saveAxis: "agility",
      saveDc: 16, // D7: NOT authored — the deployer A's own frozen base.saveTarget
      deployedBy: "A",
      armed: false, // mid-turn deployer — arms at THIS combatant's own turn-end
    });

    // A realistic single-purpose mine-deploy intent (no `site` recorded) never resolves
    // the grenade's Blast 1 for_each. Same caveat as above — see `loader.test.ts` /
    // `deployablesSurfacing.test.ts` for the strict discriminator.
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "hp_delta")).toBe(false);
  });

  test("control: the SAME arena/intent with NO ms_pattern_b_hex_charges overlay entry throws (not free-floating engine behavior)", () => {
    const state = arena(actor({ id: "A", pos: hexCell(0, 0, 0), allegiance: "pc", agility: 10, saveTarget: 16 }), actor({ id: "ENEMY", pos: hexCell(2, 0, -2), allegiance: "npc", agility: 2 }));
    const intent: RequestActivate = { type: "request_activate", actor: "A", action: "ms_pattern_b_hex_charges:0", site: hexCell(2, 0, -2) };
    expect(() =>
      resolveActivate({ state, intent, input: diceInputSource(scriptedDiceSource([1])), effects: { overlay: SEED_OVERLAY } }),
    ).toThrow(ResolveError);
  });
});
