/**
 * Entry test — `t_siege_specialist:2` (Siege Specialist rank 2, "Impact").
 *
 * RAW (`reference/lancer-data/lib/talents.json` t_siege_specialist.ranks[1]): "1/round,
 * before rolling an attack with a Cannon, all characters adjacent to you must succeed on
 * a Hull save or be knocked back by 1 space and knocked Prone. You are then pushed 1
 * space in any direction." Mechanized as a `triggered` clause, `on:"attack"`,
 * `match:{phase:"declared", weaponType:"Cannon"}` (pre-roll, gated on the FIRED weapon's type —
 * mirrors `t_hunter:1`'s Lunge; a loadout gate would fire on a Rifle shot too), capped 1/round via
 * `consumeResourceOnApply{key:ENTITY_ID, max:1}`: a `for_each` over a disk-1 (Chebyshev,
 * `packages/space/src/squareSpace.ts`'s `chebyshevDisk` — diagonal counts as adjacent)
 * around self, excluding self, where each caught character force-saves Hull, and on a
 * fail is pushed 1 away from self + knocked Prone; then an unconditional final atom
 * moves the caster.
 *
 * **FIX (this session) — the prior shipped shape's trailing self-push was a dead clause,
 * confirmed and re-authored, NOT re-derived on faith.** LL1-02 shipped
 * `{op:"forced_move", dist:1, target:"self"}` with no `away_from` (defaulting to
 * `"attacker"`); in this clause's OWN `phase:"declared"` fire, `attacker` and `self`
 * resolve to the SAME combatant, so `pushDestination`'s same-cell guard
 * (`spatialAnswerer.ts:380`, `if (world.equals(start, src)) return null;`) made that atom
 * a **structural, unconditional no-op on every fire** — never a player-choice mechanism
 * (`forced_move` has no free-direction facet). Re-authored as
 * `{op:"move_self_toward_target", dist:1, who:"self", toward:"chosen"}` — the correct
 * primitive for a self-directed "any direction" move (`t_ace:1`'s shipped Acrobatics
 * reaction is the worked precedent for the identical RAW shape).
 *
 * **UPDATE (`granted-movement-allowances` Phase 1.1) — the fire site now threads both
 * fields; this clause is functionally live for a real interactive caller.** The gap this
 * header used to describe — `fireAttackDeclared` (`resolve.ts`) threading NEITHER
 * `ctx.toward` nor `ctx.interactive`, unlike `t_ace:1`'s on_miss fire site — is closed
 * (the `declared_phase_interactive_spatial_threading` demand this header named is
 * resolved; see `granted-movement-allowances` Phase 1.1 and its
 * `lungeDeclaredHalt.test.ts`, which proves the ATTACKER-mover halt/answered-re-run round
 * trip this fire site now supports). **The test below still exercises the non-interactive
 * path on purpose** — its `effects: EffectsConfig` omits `interactive`, which resolves
 * `ctx.interactive` to `false` regardless of the threading fix, so the pinned "`to: null` +
 * deferral warning" no-op below remains the correct, faithful CLI/replay-default behavior
 * for a non-interactive caller (mirrors `resolve.onMissToward.test.ts`'s equivalent
 * non-interactive control). A LIVE interactive caller now gets the real halt/answer round
 * trip instead of a permanent no-op — that positive path isn't re-proven here (it isn't
 * this file's carrier-specific concern); it rides the generic mechanism
 * `lungeDeclaredHalt.test.ts` pins directly.
 */
import { describe, expect, test } from "bun:test";
import { resourceCapKey, squareCell, type ForcedMoveStep, type HpDeltaStep, type SaveStep, type StatusAddStep, type WeaponProfile } from "@lancer-vtt/domain";
import type { EffectsConfig, OverlayEntry } from "@lancer-vtt/rules";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "t_siege_specialist:2";
const CAP_KEY = resourceCapKey(ENTITY_ID);

const CANNON_WEAPON: WeaponProfile = {
  id: "mw_test_siege2_cannon",
  name: "Test Cannon",
  type: "Cannon",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

const RIFLE_WEAPON: WeaponProfile = { ...CANNON_WEAPON, id: "mw_test_siege2_rifle", type: "Rifle" };

const A_POS = squareCell(5, 5);
const B_POS = squareCell(5, 6); // adjacent (Chebyshev 1, cardinal)
const C_POS = squareCell(6, 6); // adjacent (Chebyshev 1, diagonal)
const FAR_POS = squareCell(5, 8); // Chebyshev 3 — outside the disk-1 blast
const T_POS = squareCell(15, 5); // the actual attack target — far outside the disk-1 blast

/** A carries the talent + a weapon (Cannon by default); B/C are adjacent, FAR is not; T is the attack's own target. */
function setup(opts: { weapon?: WeaponProfile; weapons?: WeaponProfile[]; resources?: Record<string, number> } = {}) {
  return arena(
    combatant("A", { weapons: opts.weapons ?? [opts.weapon ?? CANNON_WEAPON], pos: A_POS, attackBonus: 2, pilotEffectIds: [ENTITY_ID], resources: opts.resources }),
    combatant("B", { save: 0, pos: B_POS }),
    combatant("C", { save: 0, pos: C_POS }),
    combatant("FAR", { save: 0, pos: FAR_POS }),
    combatant("T", { evasion: 8, pos: T_POS }),
  );
}

function intentFor(weapon: WeaponProfile): RequestAttack {
  return { type: "request_attack", attacker: "A", target: { kind: "unit", id: "T" }, weapon: weapon.id, accuracy: 0 };
}

describe("t_siege_specialist:2 — Impact's 1/round Cannon-gated pre-roll adjacent-disk Hull save (knockback+Prone) + an honestly-deferred self-directed push (non-interactive caller — the fire site now supports the real halt too, see the header UPDATE note)", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as the capped, fired-Cannon-matched, pre-roll for_each(disk-1, exclude self) Hull-save clause, ending in a self-directed move_self_toward_target{toward:\"chosen\"}", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", phase: "declared", weaponType: "Cannon" },
          consumeResourceOnApply: { key: ENTITY_ID, max: 1 },
          effect: [
            {
              op: "for_each",
              in: { shape: "disk", size: 1, origin: "self", select: "character", exclude_origin: true },
              as: "target",
              effect: [
                {
                  op: "force_save",
                  stat: "hull",
                  actor: "target",
                  // session-one-combat-readiness Phase 6.1 (D7): this save's on_fail bundles BOTH
                  // a knockback AND Prone, and force_save.cause is single-valued — "prone" chosen
                  // as the representative cause (ms_stable_structure grants the identical +1 for
                  // either "prone"/"knockback", so this is a labeling call, not a mechanical one).
                  cause: "prone",
                  on_fail: [
                    { op: "forced_move", dist: 1, target: "target", away_from: "self" },
                    { op: "add_status", status: "Prone", until: { kind: "until_removed" }, target: "target" },
                  ],
                },
              ],
            },
            { op: "move_self_toward_target", dist: 1, who: "self", toward: "chosen" },
          ],
        },
      ],
    });
  });

  test("a Cannon-carrying attacker's declared attack force-saves EVERY adjacent character (B cardinal, C diagonal — Chebyshev disk-1), a failed save knocks back + Prones, a passed save does neither, FAR (distance 3) is untouched, and the caster's own trailing self-directed move is an honest recorded no-op for this NON-interactive caller — all BEFORE the primary attack resolves normally against T", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup();
    // Draw order (pre-roll fire, THEN the to-hit/damage roll): [B's Hull save, C's Hull save, to-hit, damage].
    // B: d20=1 -> 1+0=1 < DC 10 -> fail. C: d20=15 -> 15+0=15 >= DC 10 -> pass.
    // to-hit: d20=10 -> total 12 (attackBonus 2) >= T's evasion 8 -> hit, not crit. Damage d6=4.
    const r = resolvedOrThrow(
      resolve({ state, intent: intentFor(CANNON_WEAPON), input: diceInputSource(scriptedDiceSource([1, 15, 10, 4])), actorId: "atk", effects }),
    );

    // The pre-roll fire happens BEFORE the to-hit roll.
    const ops = r.steps.map((s) => s.op);
    const firstSaveIdx = ops.indexOf("save");
    expect(firstSaveIdx).toBeGreaterThanOrEqual(0);
    expect(firstSaveIdx).toBeLessThan(ops.indexOf("to_hit"));

    const saves = r.steps.filter((s): s is SaveStep => s.op === "save");
    expect(saves).toHaveLength(2); // only B and C — FAR and T are outside the disk-1 blast, A is excluded (exclude_origin)
    expect(saves.find((s) => s.actor === "B")).toMatchObject({ against: "hull", result: "fail" });
    expect(saves.find((s) => s.actor === "C")).toMatchObject({ against: "hull", result: "pass" });
    expect(saves.some((s) => s.actor === "FAR" || s.actor === "T")).toBe(false);

    // B failed: knocked back 1 space away from A. Not a naive straight-line (5,6)->(5,7):
    // `awayStep`'s tie-break (`spatialAnswerer.ts`) walks B's OWN neighbors in a fixed
    // `DIRECTIONS` order and accepts the first one both a Chebyshev-step-further from A
    // AND on a Bresenham `world.line(A, candidate)` that happens to pass through B's cell
    // — for this geometry the diagonal (6,7) satisfies that before the cardinal (5,7)
    // does, so (6,7) wins. Asserted exactly (not "some push happened") precisely so a
    // future engine tie-break change is caught here.
    const forcedMoves = r.steps.filter((s): s is ForcedMoveStep => s.op === "forced_move");
    const bPush = forcedMoves.find((s) => s.target === "B");
    expect(bPush).toEqual({ op: "forced_move", target: "B", from: B_POS, to: squareCell(6, 7), distance: 1 });
    const prone = r.steps.find((s): s is StatusAddStep => s.op === "status_add" && s.target === "B");
    expect(prone).toEqual({ op: "status_add", target: "B", status: "Prone", expiry: { kind: "until_removed" }, source: "A" });

    // C passed: no push, no Prone.
    expect(forcedMoves.some((s) => s.target === "C")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add" && s.target === "C")).toBe(false);

    // The caster's own trailing move (`{op:"move_self_toward_target", dist:1, who:"self",
    // toward:"chosen"}`) is a genuine, recorded NO-OP HERE — see the header UPDATE note.
    // The fire site (`fireAttackDeclared`) threads `ctx.toward`/`ctx.interactive` now
    // (`granted-movement-allowances` Phase 1.1), but THIS test's `effects` deliberately
    // omits `interactive`, so `ctx.interactive` is `false` and the halt branch correctly
    // doesn't fire — `towardCell` resolves `null`, `to` is null, and a "could not place"
    // deferral warning is surfaced (never a silently-dropped step) — it still grounds
    // through the SAME `forced_move` step shape (`op: "forced_move"`), since
    // `move_self_toward_target` reuses that step for both voluntary and involuntary moves.
    const selfPush = forcedMoves.find((s) => s.target === "A");
    // `to: null` ⇒ travelled distance 0 (`granted-movement-allowances` Phase 2.3), not the
    // authored `dist:1` ceiling — nothing moved, so nothing travelled.
    expect(selfPush).toEqual({ op: "forced_move", target: "A", from: A_POS, to: null, distance: 0 });
    expect(r.warnings.some((w) => w.includes("move_self_toward_target") && w.includes("could not place"))).toBe(true);
    expect(forcedMoves).toHaveLength(2); // exactly B's push + A's honest no-op — nothing else moved

    // The 1/round cap consumed.
    expect(r.resourceCapConsumeSteps).toEqual([{ op: "resource_delta", target: "A", key: CAP_KEY, delta: 1 }]);

    // The primary Cannon attack against T resolves completely normally — the pre-roll
    // rider doesn't perturb it.
    const toHit = r.steps.find((s) => s.op === "to_hit") as { result: string } | undefined;
    expect(toHit?.result).toBe("hit");
    expect(r.steps.some((s) => s.op === "damage")).toBe(true);
    const hpDeltas = r.steps.filter((s): s is HpDeltaStep => s.op === "hp_delta");
    expect(hpDeltas.some((s) => s.target === "T")).toBe(true);
  });

  test("control: an attacker with NO Cannon in its loadout (a Rifle instead) — the weaponType match refuses, no save/push/Prone fires at all, only the ordinary attack resolves", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ weapon: RIFLE_WEAPON });
    const r = resolvedOrThrow(
      resolve({ state, intent: intentFor(RIFLE_WEAPON), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.steps.some((s) => s.op === "status_add")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
    expect(r.steps.some((s) => s.op === "to_hit")).toBe(true);
  });

  test("control: RAW is \"before rolling an attack WITH a Cannon\" — a mech carrying a Cannon AND a Rifle fires the Rifle: no save/push/Prone, and the 1/round cap is NOT spent, so its Cannon shot later this round still gets Impact", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ weapons: [CANNON_WEAPON, RIFLE_WEAPON] });
    const rifle = resolvedOrThrow(
      resolve({ state, intent: intentFor(RIFLE_WEAPON), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }),
    );
    expect(rifle.steps.some((s) => s.op === "save")).toBe(false);
    expect(rifle.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(rifle.resourceCapConsumeSteps).toBeUndefined();
    expect(rifle.steps.some((s) => s.op === "to_hit")).toBe(true);

    const cannon = resolvedOrThrow(
      resolve({ state, intent: intentFor(CANNON_WEAPON), input: diceInputSource(scriptedDiceSource([20, 20, 10, 4])), actorId: "atk", effects }),
    );
    expect(cannon.steps.filter((s) => s.op === "save")).toHaveLength(2);
  });

  test("control: the 1/round cap already spent this round — no save/push/Prone fires, the ordinary attack still resolves", () => {
    const overlay: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const effects: EffectsConfig = { overlay };
    const state = setup({ resources: { [CAP_KEY]: 1 } });
    const r = resolvedOrThrow(
      resolve({ state, intent: intentFor(CANNON_WEAPON), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
    expect(r.resourceCapConsumeSteps).toBeUndefined();
    expect(r.steps.some((s) => s.op === "to_hit")).toBe(true);
  });

  test("control: without the entity in the overlay, a Cannon attack fires no save/push/Prone at all — only the ordinary attack resolves", () => {
    const effects: EffectsConfig = { overlay: SEED_OVERLAY };
    const state = setup();
    const r = resolvedOrThrow(
      resolve({ state, intent: intentFor(CANNON_WEAPON), input: diceInputSource(scriptedDiceSource([10, 4])), actorId: "atk", effects }),
    );
    expect(r.steps.some((s) => s.op === "save")).toBe(false);
    expect(r.steps.some((s) => s.op === "forced_move")).toBe(false);
  });
});
