/**
 * **`EffectsConfig.directionAnswerable: false` — the belt-and-braces half of the
 * direction-answer work.**
 *
 * The headline fix gave `RequestBarrage` a `reactionToward` slot, so the two shipped
 * carriers (`t_hunter:1`'s Lunge, `t_siege_specialist:2`'s Impact) are answerable in a Barrage —
 * proven at the room seam in `backend/src/barrageDirectionRoundtrip.integration.test.ts`. This
 * file proves the *other* half: an intent shape that STILL has no answer slot must **degrade**,
 * never halt.
 *
 * Why that half has to exist at all: the room resolves EVERY intent with `interactive: true`
 * (`refereeIntent.ts`'s `cfg`, unconditional), and the client answers a direction halt by
 * re-submitting the ECHOED WIRE INTENT with the picked cell on it. Several shapes that reach
 * `resolve()`/`fireAttackDeclared` carry no such field — `request_full_tech` (whose sub-intent is
 * synthesized, so the answer has nowhere to ride back), `request_activate`, `request_stabilize`,
 * `request_overcharge`. Any of them halting for a direction would be an unanswerable prompt: a
 * permanent mid-encounter hang. `Barrage` was the one that actually bit; the guard is what stops
 * the next one from being a live-game bug instead of a warning line.
 *
 * The seam under test is deliberately the ENGINE (`resolve()`'s own return value), not the room:
 * the guard is a pure `EffectsConfig`/`EffectContext` behaviour, and pinning it here means it
 * holds for whichever intent shape lacks the slot next, rather than for one fixture's routing.
 * `intentCarriesReactionToward`'s own table is `satisfies`-constrained against the intent union,
 * so the wiring from shape → flag is compile-enforced and not re-proven here.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type WeaponProfile } from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { resolve, diceInputSource, type EffectsConfig, type Resolved } from "./resolve";
import { SEED_OVERLAY, parseOverlayEntry, type OverlayEntry } from "./effects";
import { intentCarriesReactionToward, type GenericResolutionIntent } from "./referee/refereeIntent";

const GM = "gm";

/**
 * Reads a SHIPPED sidecar overlay entry straight off disk and schema-gates it through
 * `parseOverlayEntry` (the `previewAttackDeclaredChoice.test.ts` discipline) — the degrade has to
 * be proven against the clauses that actually ship, not a stand-in shaped like them.
 */
function loadRealSidecarEntry(slug: string): OverlayEntry {
  const path = join(import.meta.dir, "../../../../packs/core-rulebook/sidecar/overlay", `${slug}.json`);
  const gated = parseOverlayEntry(JSON.parse(readFileSync(path, "utf8")) as unknown);
  if (!gated.success) throw new Error(`shipped sidecar entry "${slug}" failed the schema gate: ${gated.error.message}`);
  return gated.data;
}

const HUNTER = loadRealSidecarEntry("t_hunter-1"); // `upTo: true` — the MAGNITUDE question
const SIEGE = loadRealSidecarEntry("t_siege_specialist-2"); // `toward: "chosen"` — the DIRECTION question

const AUX_MELEE: WeaponProfile = {
  id: "mw_test_lunge_blade", name: "Test Lunge Blade", type: "Melee", mount: "Auxiliary",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
};
const CANNON: WeaponProfile = {
  id: "mw_test_cannon", name: "Test Cannon", type: "Cannon", mount: "Main",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, ap: false, overkill: false, reliable: 0,
};

/** Args object rather than positionals — `CODE_STYLE.md`'s `max-params-3` oxlint gate. */
function mech(args: { id: string; pos: Combatant["pos"]; over?: Partial<Combatant["base"]>; weapons?: WeaponProfile[] }): Combatant {
  const { id, pos, over = {}, weapons = [] } = args;
  return {
    id, kind: "mech", name: id, pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons, allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

/** A at (0,0) carrying `talent`; B far off at (10,0) with evasion 20, so a d20=1 always misses
 * and the attack never draws a damage roll — the declared phase is the only thing under test. */
function arena(talent: OverlayEntry, weapon: WeaponProfile): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of [
    mech({ id: "A", pos: squareCell(0, 0), over: { pilotEffectIds: [talent.id] }, weapons: [weapon] }),
    mech({ id: "B", pos: squareCell(10, 0), over: { evasion: 20} }),
  ]) {
    s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  }
  return s;
}

const attack = (weapon: WeaponProfile): RequestAttack =>
  ({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: weapon.id, accuracy: 0 });

const effects = (talent: OverlayEntry, directionAnswerable?: boolean): EffectsConfig => ({
  overlay: { ...SEED_OVERLAY, [talent.id]: talent },
  interactive: true,
  ...(directionAnswerable !== undefined ? { directionAnswerable } : {}),
});

function run(talent: OverlayEntry, weapon: WeaponProfile, directionAnswerable?: boolean) {
  return resolve({
    state: arena(talent, weapon),
    intent: attack(weapon),
    input: diceInputSource(scriptedDiceSource([1])),
    actorId: "atk",
    effects: effects(talent, directionAnswerable),
  });
}

function resolved(r: ReturnType<typeof resolve>): Resolved {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

/** The mover's own `forced_move` step (the declared-phase walk), if one was recorded. */
const moveStep = (r: Resolved) => r.command.steps.find((s) => s.op === "forced_move" && s.target === "A");

describe("directionAnswerable: false — a spatial halt with nowhere to answer degrades instead of hanging", () => {
  test("t_hunter:1 (upTo, the MAGNITUDE question) — walks the FULL authored 3 and says why", () => {
    const r = resolved(run(HUNTER, AUX_MELEE, false));
    const move = moveStep(r);
    expect(move).toBeDefined();
    // The direction was never in question (`toward` defaults to `"target"`, engine-derived), so
    // there IS a sane degrade: take the whole authored allowance. B sits at (10,0), far enough
    // that the don't-end-on-the-target backoff never bites, so the walk is a clean 3.
    expect(move).toMatchObject({ op: "forced_move", from: { x: 0, y: 0 }, to: { x: 3, y: 0 }, distance: 3 });
    expect(r.warnings.some((w) => w.includes("no direction answer is possible") && w.includes("(full authored 3)"))).toBe(true);
  });

  test("t_siege_specialist:2 (toward: chosen, the DIRECTION question) — records an honest no-op and says why", () => {
    const r = resolved(run(SIEGE, CANNON, false));
    const move = moveStep(r);
    expect(move).toBeDefined();
    // Nothing to degrade TO here: the heading itself was the unanswerable question, so inventing
    // one would move a mech somewhere its controller never chose. `to: null` is the honest record.
    expect(move).toMatchObject({ op: "forced_move", to: null });
    expect(r.warnings.some((w) => w.includes("no direction answer is possible") && w.includes("(no-op)"))).toBe(true);
  });

  test("POSITIVE CONTROL — the SAME two clauses, same interactive config, WITHOUT the flag still halt for a real answer", () => {
    // Guards the hollow-fix shape: if these degraded too, the two tests above would pass because
    // the halt is dead everywhere, not because the flag discriminates.
    expect(run(HUNTER, AUX_MELEE).kind).toBe("needs_decision");
    expect(run(SIEGE, CANNON).kind).toBe("needs_decision");
    // …and the flag set explicitly TRUE is the same as absent (the default is "answerable").
    expect(run(HUNTER, AUX_MELEE, true).kind).toBe("needs_decision");
  });

  test("intentCarriesReactionToward names exactly the shapes whose wire type has the slot", () => {
    // The table itself is `satisfies`-constrained against the intent union, so it cannot drift
    // from the wire types. This pins the OTHER direction — that the shapes we believe are
    // unanswerable today really are, so the degrade above is reachable rather than theoretical.
    const carries = (i: GenericResolutionIntent): boolean => intentCarriesReactionToward(i);
    expect(carries({ type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, accuracy: 0 })).toBe(true);
    expect(carries({ type: "request_barrage", attacker: "A", weapon: "w", target: { kind: "unit", id: "B" }, accuracy: 0 })).toBe(true);
    expect(carries({ type: "request_full_tech", actor: "A", option: "invade_option", target: "B" })).toBe(false);
    expect(carries({ type: "request_activate", actor: "A", action: "act" })).toBe(false);
    expect(carries({ type: "request_stabilize", actor: "A", primary: "cool" })).toBe(false);
    expect(carries({ type: "request_overcharge", actor: "A" })).toBe(false);
  });
});
