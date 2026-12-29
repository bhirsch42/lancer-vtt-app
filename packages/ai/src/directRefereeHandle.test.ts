/**
 * `DirectRefereeHandle` proofs. Two tiers:
 *   - **Dispatch-unit tests**: each routed branch (`refereeCommand`-hooked commands, the plain
 *     command fallback, `refereeMove`, the `refereeIntent` generic family, the out-of-scope
 *     intent throw) is exercised directly against `submit()`, against a minimal hand-rolled
 *     encounter — proves the dispatch table in `./directRefereeHandle.ts`'s header, not full
 *     combat.
 *   - **The validation-tier proof**: a REAL two-sided fight,
 *     driven end-to-end by `@lancer-vtt/ai`'s own `runMatch` + autoplay policy over a
 *     `DirectRefereeHandle` (no fake, no stub — real weapons, real referee, real dice via
 *     `seededDiceSource`), runs to a `decided`/`inconclusive` termination with zero rejections
 *     and zero watchdog trips; and the SAME seed run twice independently produces byte-identical
 *     outcomes + forward logs (byte-reproducibility), while a DIFFERENT seed is free to diverge.
 */
import { describe, expect, test } from "bun:test";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { unwrap } from "@lancer-vtt/shared";
import { loadCoreCompendium } from "@lancer-vtt/compendium";
import { seededDiceSource, scriptedDiceSource } from "@lancer-vtt/rules";
import { DirectRefereeHandle } from "./directRefereeHandle";
import { runMatch } from "./matchRunner";

const GM = "gm";
const compendium = loadCoreCompendium();

function mech(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, allegiance: "pc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

function npc(id: string, over: Partial<Combatant["base"]> = {}, pos: Combatant["pos"] = null): Combatant {
  return {
    id,
    kind: "npc",
    name: id,
    base: { maxHp: 10, armor: 0, evasion: 6, edef: 6, speed: 4, size: 1, allegiance: "npc", weapons: [], ...over },
    current: { hp: over.maxHp ?? 10, heat: 0 },
    statuses: [],
    pos,
  };
}

const RIFLE = { id: "rifle", name: "Rifle", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" as const }, range: [{ kind: "range" as const, val: 10 }], ap: false, overkill: false, reliable: 0 };

function arena(...combatants: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of combatants) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return s;
}

describe("DirectRefereeHandle — dispatch table", () => {
  test("a hooked command (activate_unit) routes through refereeCommand and applies to the real history", async () => {
    const state = arena(mech("A", {}, squareCell(0, 0)), npc("B", {}, squareCell(2, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    const obs = await handle.submit({ kind: "command", command: { type: "activate_unit", actorId: GM, combatantId: "A" } });

    expect(obs.rejection).toBeNull();
    expect(obs.prompt).toBeNull();
    expect(obs.state.activation.turn.phase).toBe("acting");
    expect(obs.state.activation.turn.phase === "acting" && obs.state.activation.turn.actor).toBe("A");
  });

  test("a non-hooked command (add_combatant) applies via the plain reducer fallback, no referee involved", async () => {
    const state = arena(mech("A", {}, squareCell(0, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    const obs = await handle.submit({ kind: "command", command: { type: "add_combatant", actorId: GM, combatant: npc("B", {}, squareCell(2, 0)) } });

    expect(obs.rejection).toBeNull();
    expect(obs.state.combatants["B"]).toBeDefined();
  });

  test("an illegal command surfaces as a rejection observation, not a thrown error", async () => {
    const state = arena(mech("A", {}, squareCell(0, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    // end_turn with nobody acting yet is illegal (refereeCommand-hooked, reducer-level reject).
    const obs = await handle.submit({ kind: "command", command: { type: "end_turn", actorId: GM, combatantId: "A" } });

    expect(obs.rejection).not.toBeNull();
    expect(obs.prompt).toBeNull();
  });

  test("a request_move intent routes through refereeMove", async () => {
    const state = arena(mech("A", { speed: 4 }, squareCell(0, 0)), npc("B", {}, squareCell(5, 5)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });
    await handle.submit({ kind: "command", command: { type: "activate_unit", actorId: GM, combatantId: "A" } });

    const obs = await handle.submit({ kind: "intent", intent: { type: "request_move", combatantId: "A", to: squareCell(1, 0) } });

    expect(obs.rejection).toBeNull();
    expect(obs.state.combatants["A"]!.pos).toEqual(squareCell(1, 0));
  });

  test("a generic resolution intent (request_attack) routes through refereeIntent and reports resolutionSteps", async () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    const handle = new DirectRefereeHandle({ state, dice: scriptedDiceSource([15, 4]) }); // hits, 4 damage
    await handle.submit({ kind: "command", command: { type: "activate_unit", actorId: GM, combatantId: "A" } });

    const obs = await handle.submit({ kind: "intent", intent: { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: "rifle", accuracy: 0 } });

    expect(obs.rejection).toBeNull();
    expect(obs.resolutionSteps.length).toBeGreaterThan(0);
    expect(obs.state.combatants["B"]!.current.hp).toBe(6); // 10 - 4
    // `resolution-narration` 2.4: the SAME primary broadcast rider `resolutionSteps` comes off also
    // carries the `about` breadcrumb, and this handle forwards it so a caller's one-line trace can
    // be written by the shared narrator (`narrateResolution`) instead of a second summarizer. A
    // narrator with no `about` degrades to "attacks" with no weapon name, so losing this field is
    // a silent prose regression, not a type error — hence the pin.
    expect(obs.about?.actor).toBe("A");
    expect(obs.about?.weapon?.name).toBe(RIFLE.name);
  });

  test("a non-resolving submission carries NO `about` key at all — absent, never an explicit undefined (resolution-narration 2.4)", async () => {
    const state = arena(mech("A", { weapons: [RIFLE] }, squareCell(0, 0)), npc("B", { evasion: -10 }, squareCell(2, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    const obs = await handle.submit({ kind: "command", command: { type: "activate_unit", actorId: GM, combatantId: "A" } });

    expect(obs.resolutionSteps).toEqual([]);
    expect("about" in obs).toBe(false);
  });

  test("door (b) closed: a request_activate naming an action the actor does NOT carry is rejected — DirectRefereeHandle skips the room's entire shared gate ladder (this file's own header), so refereeIntent's carrier-ownership wall is the ONLY thing standing between a forged activate and a live resolve on this funnel (granted-action-carrier-ownership, F1 REVISED placement)", async () => {
    const state = arena(mech("A", {}, squareCell(0, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    // No compendium/sidecar wired (default SEED_OVERLAY) and no activate_unit call — deliberately
    // minimal, since the point is that NOTHING upstream of refereeIntent stops this: no budget
    // gate, no turn gate, no `checkGrantedActionLegality` (all room-only, all skipped by this
    // funnel per its own header). A carried id isn't needed to prove the wall fires; a forged one
    // that names nothing "A" carries proves it just as cleanly.
    const obs = await handle.submit({ kind: "intent", intent: { type: "request_activate", actor: "A", action: "zzz_forged_activate_id_not_carried" } });

    expect(obs.rejection).not.toBeNull();
    expect(obs.rejection?.category).toBe("illegal");
    expect(obs.rejection?.reason).toContain("zzz_forged_activate_id_not_carried");
    // No resolve reached — the actor's own HP (irrelevant to this action, but a cheap discriminating
    // read) and the state are otherwise untouched.
    expect(obs.state.combatants["A"]!.current.hp).toBe(10);
  });

  test("an out-of-scope intent type (outside request_move + the generic family) throws rather than silently no-op", async () => {
    const state = arena(mech("A", {}, squareCell(0, 0)));
    const handle = new DirectRefereeHandle({ state, dice: seededDiceSource(1) });

    await expect(handle.submit({ kind: "intent", intent: { type: "request_hide", combatantId: "A" } as never })).rejects.toThrow(/unrouted intent type/);
  });
});

describe("DirectRefereeHandle — a real seeded fight, driven end-to-end by runMatch", () => {
  function fixture(): EncounterState {
    return arena(mech("pc1", { weapons: [RIFLE] }, squareCell(0, 0)), npc("npc1", { weapons: [RIFLE] }, squareCell(2, 0)));
  }

  test("a seeded two-sided fight resolves to termination — zero rejections, zero watchdog trips", async () => {
    const handle = new DirectRefereeHandle({ state: fixture(), dice: seededDiceSource(42) });

    const outcome = await runMatch({ handle, compendium, roundCap: 30 });

    expect(outcome.kind).not.toBe("aborted");
    expect(["decided", "inconclusive"]).toContain(outcome.kind);
  });

  test("byte-reproducibility: the SAME seed produces an identical outcome + forward log across two independent runs", async () => {
    const handleA = new DirectRefereeHandle({ state: fixture(), dice: seededDiceSource(1234) });
    const outcomeA = await runMatch({ handle: handleA, compendium, roundCap: 30 });

    const handleB = new DirectRefereeHandle({ state: fixture(), dice: seededDiceSource(1234) });
    const outcomeB = await runMatch({ handle: handleB, compendium, roundCap: 30 });

    expect(outcomeA.kind).not.toBe("aborted");
    expect(outcomeB).toEqual(outcomeA);
    expect(await handleB.getState()).toEqual(await handleA.getState());
    expect(handleB.resolvedLog()).toEqual(handleA.resolvedLog());
  });

  test("a DIFFERENT seed is free to diverge from the first (sanity — this is not a tautological always-equal comparator)", async () => {
    const handleA = new DirectRefereeHandle({ state: fixture(), dice: seededDiceSource(1234) });
    const outcomeA = await runMatch({ handle: handleA, compendium, roundCap: 30 });

    const handleC = new DirectRefereeHandle({ state: fixture(), dice: seededDiceSource(999) });
    const outcomeC = await runMatch({ handle: handleC, compendium, roundCap: 30 });

    expect(outcomeA.kind).not.toBe("aborted");
    expect(outcomeC.kind).not.toBe("aborted");
    // The two seeds' forward logs diverge (different dice → different hit/damage rolls at
    // minimum) — proves the equality above is exercising real dice-driven content, not two
    // vacuously-empty logs or a comparator that can't fail.
    expect(handleC.resolvedLog()).not.toEqual(handleA.resolvedLog());
  });
});
