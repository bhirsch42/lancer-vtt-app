/**
 * `t_ace:1` ("Acrobatics") REACHES from a real pilot sheet, given `ms_type_i_flight_system`'s real
 * election affordance (Flying, turn-end-scoped). `packs/core-rulebook/entries/talents/ace.1.test.ts`
 * already proves the DSL atoms function correctly, but it drives them over HAND-BUILT `Combatant`s
 * with `pilotEffectIds`/`statuses` set directly — exactly the freeze-bypassing shape that cannot
 * count as evidence of reach (real spawnMech/spawnPilot over the real compendium, or it does not
 * count). This file is the missing half: a REAL `spawnMech` (real core compendium, real shipped
 * `packs/core-rulebook/sidecar`, merged the way `WorldRooms.boot` merges it — mirrors
 * `typeIFlightElection.test.ts`) whose pilot really took the Ace talent and really elects Type-I
 * flight through the real `request_activate` → `checkGrantedActionLegality` → `resolveActivate`
 * pipeline, never a hand-stamped `Flying` status.
 *
 * Five things proved, in order:
 *   1. **Positive A** — a real Ace pilot who really elects Type-I flight gets +1 on a real Agility
 *      `force_save`, folded at `interpretForceSaveRoll`'s seam (`saves.ts`'s sibling site), off the
 *      mech's real frozen `base.pilotEffectIds`.
 *   2. **Discriminating negative A1** — the SAME mech, NOT flying, gets no bonus.
 *   3. **Discriminating negative A2** — the SAME mech, flying, gets NO bonus on a save of a
 *      DIFFERENT stat (Hull) — `saveScope: { stat: "agility" }` is genuinely scoped, not an
 *      unconditional +1 that happens to have been observed once on an Agility save.
 *   4. **Positive B** — the on-miss reposition (`move_self_toward_target`, `dist: 2`) actually
 *      fires end to end for the SAME real, electing, flying mech, observed at the applied step
 *      stream (`ResolvedStep[]`), not by reading a status list.
 *   5. **Discriminating negative B1** — it does NOT fire on a HIT, and does NOT fire when the mech
 *      never elected (not flying).
 *
 * **Every arm below was red-green witnessed by a targeted, one-at-a-time mutation of the shipped
 * `packs/core-rulebook/sidecar/overlay/t_ace-1.json`, then reverted.** Do not re-litigate the
 * atoms' correctness here; that's `talents/ace.1.test.ts`'s job. This file's only job is
 * reachability.
 *
 * The shipped clause carries `optional: true` + `name: "Acrobatics"`, so a real reach of
 * Positive B halts on a genuine consent decision (who = the missed defender m1) before the spatial
 * one, and an unaccepted/uncapped offer never repositions at all. Positive B below threads both
 * real answers to restore the reachability proof; it does not re-litigate the gate's shape
 * (options, decline, the 1/round cap) — that's `talents/ace.1.test.ts`'s job, this file's job
 * stays reachability.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { saveBonusFor } from "@lancer-vtt/domain";
import { loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type PilotData,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { scriptedDiceSource } from "../dice";
import { checkGrantedActionLegality } from "./economy";
import { SEED_OVERLAY } from "./effects";
import type { EffectAtom } from "./effects/atoms";
import { interpretEffect } from "./effects/interpret";
import { mergeOverlays } from "./effects/loader";
import { loadSidecarChain, parseSidecar, requireSidecarContent, type SidecarFiles } from "./effects/sidecar";
import { diceInputSource, resolve, resolveActivate, type NeedsDecision, type ResolveResult } from "./resolve";
import { spawnMech } from "./spawn";

// `npc-features-fielded-roster` Phase 3.5+ folded `npcf_*`-keyed entries into
// `packs/core-rulebook/sidecar`, so the WHOLE-pack `requireSidecarContent` check below needs the
// purchased NPC `.lcp` merged in too, unrelated to this file's own facets — see
// `pilot-gear/stealth-hardsuit.test.ts`'s identical fix for the full reasoning. (No count named on
// purpose: the roster lane keeps landing entries. `requireSidecarContent` is the AUTHORING gate
// and still throws whole-pack — `decisions/0135`'s 2026-09-03 amendment made only the BOOT
// loader per-entry, via `partitionSidecarContent`, so this file's use is unaffected.)
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const compendium = loadCoreCompendium([loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)))]);
const EVEREST = "mf_standard_pattern_i_everest";
const TYPE_I = "ms_type_i_flight_system";
const TYPE_I_ELECT = `${TYPE_I}:0`;
const ACE_TALENT = "t_ace";

// ── the real shipped sidecar, merged the way WorldRooms.boot merges it (mirrors
// typeIFlightElection.test.ts / pilotGearVectorMove.test.ts / actionRegistryOverlayMint.test.ts /
// tgAccurateRealSpawn.test.ts) — never a hand-built overlay entry ──
const SIDECAR_DIR = join(import.meta.dir, "..", "..", "..", "..", "packs", "core-rulebook", "sidecar");
function readSidecarFiles(dir: string): SidecarFiles {
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  const overlayNames = readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"));
  for (const name of overlayNames) files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  return files;
}
const parsed = parseSidecar(readSidecarFiles(SIDECAR_DIR));
requireSidecarContent(parsed.entries, compendium);
const MERGED = mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));

/**
 * A real level-2 GMS Everest pilot who took Ace rank 1 and (optionally) equipped Type-I Flight
 * System — mirrors `typeIFlightElection.test.ts`'s `mechPilot`, plus a real `talents` take so
 * `spawnMech`'s `freezePilotEffectIds` really freezes `t_ace:1` onto `base.pilotEffectIds`.
 */
function acePilot(id: string, opts: { flightSystem?: boolean; ace?: boolean } = {}): PilotData {
  const { flightSystem = true, ace = true } = opts;
  return {
    id,
    callsign: id,
    name: id,
    level: 2,
    mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
    skills: {},
    talents: ace ? { [ACE_TALENT]: 1 } : {},
    licenses: [],
    coreBonuses: [],
    gear: [],
    printedMechs: {},
    mechs: [
      {
        id: "m1",
        name: "M1",
        frameId: EVEREST,
        activeLoadoutIndex: 0,
        loadouts: [{ id: "l1", name: "Default", mounts: [], systems: flightSystem ? [TYPE_I] : [] }],
      },
    ],
    owner: "actor-1",
  };
}

/** Add a real-spawned combatant at `pos` and activate it (its turn), mirroring typeIFlightElection.test.ts. */
function placeAndActivate(state: EncounterState, combatant: Combatant, pos: NonNullable<Combatant["pos"]>): EncounterState {
  let s = unwrap(applyEncounter(state, { type: "add_combatant", actorId: "gm", combatant: { ...combatant, pos } })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: combatant.id })).state;
  return s;
}

/** Elect Type-I flight through the REAL request_activate -> checkGrantedActionLegality -> resolveActivate pipeline — never a hand-stamped status. */
function electFlight(state: EncounterState, mechId: string): EncounterState {
  const legal = checkGrantedActionLegality({ state, actor: mechId, action: TYPE_I_ELECT, overlay: MERGED });
  if (!legal.ok) throw new Error(`expected the election to be legal, got: ${JSON.stringify(legal)}`);
  const election = resolveActivate({
    state,
    intent: { type: "request_activate", actor: mechId, action: TYPE_I_ELECT },
    input: diceInputSource(scriptedDiceSource([])),
    effects: { overlay: MERGED },
  });
  if (election.kind !== "resolved") throw new Error(`expected the election to resolve, got ${election.kind}`);
  return unwrap(applyEncounter(state, election.command)).state;
}

/** Spawn a real Everest mech ("m1") for pilot `id`, added to a fresh 2D-square arena, activated. */
function spawnedArena(id: string, opts: { flightSystem?: boolean; ace?: boolean } = {}): EncounterState {
  const spawned = spawnMech({ combatantId: "m1", pilotData: acePilot(id, opts), mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(`spawn failed: ${JSON.stringify(spawned)}`);
  return placeAndActivate(emptyEncounter("enc", "Arena", "2d-square"), spawned.value, squareCell(0, 0));
}

describe("Phase 4.3 Positive A / discriminating negatives A1+A2 — the Agility save bonus, folded off a REAL spawnMech's frozen pilotEffectIds", () => {
  test("Positive A: a real Ace mech that REALLY elects Type-I flight gets +1 on a real Agility force_save", () => {
    let s = spawnedArena("pA");
    s = electFlight(s, "m1");
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.m1!, "agility");
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "m1", target: "m1", attacker: "m1" }, dice: scriptedDiceSource([4, 1]), overlay: MERGED });
    const total = 4 + bonus + 1;
    // The flight-gated Agility boon names itself on the recorded step, so a player sees WHY the
    // save rolled better while flying, not merely THAT it did.
    expect(r.steps).toEqual([
      {
        op: "save",
        actor: "m1",
        against: "agility",
        d20: 4,
        accuracy: 1,
        accuracyContributions: [{ name: "t_ace:1", carrier: "m1", value: 1 }],
        bonus,
        total,
        dc: 15,
        result: total >= 15 ? "pass" : "fail",
      },
    ]);
  });

  test("Discriminating negative A1: the SAME mech, NOT flying (never elected), gets no bonus on the same Agility save", () => {
    const s = spawnedArena("pA1");
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(false);

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.m1!, "agility");
    const atom: EffectAtom = { op: "force_save", stat: "agility", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "m1", target: "m1", attacker: "m1" }, dice: scriptedDiceSource([4]), overlay: MERGED });
    const total = 4 + bonus;
    expect(r.steps).toEqual([{ op: "save", actor: "m1", against: "agility", d20: 4, accuracy: 0, bonus, total, dc: 15, result: total >= 15 ? "pass" : "fail" }]);
  });

  test("Discriminating negative A2: the SAME mech, flying, gets NO bonus on a DIFFERENT stat's save (Hull) — saveScope.stat genuinely excludes it", () => {
    let s = spawnedArena("pA2");
    s = electFlight(s, "m1");
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // The save ROLL bonus is resolved per HASE axis now (`decisions/0163`), so the expected
    // bonus is read the same way the engine reads it — never off the deleted flat `save`.
    const bonus = saveBonusFor(s.combatants.m1!, "hull");
    const atom: EffectAtom = { op: "force_save", stat: "hull", dc: 15, actor: "target", on_fail: [] };
    const r = interpretEffect([atom], { state: s, actors: { self: "m1", target: "m1", attacker: "m1" }, dice: scriptedDiceSource([4]), overlay: MERGED });
    const total = 4 + bonus;
    expect(r.steps).toEqual([{ op: "save", actor: "m1", against: "hull", d20: 4, accuracy: 0, bonus, total, dc: 15, result: total >= 15 ? "pass" : "fail" }]);
  });
});

// ── on-miss reposition half — real resolve() attack pipeline ─────────────────────────

const PLAIN_WEAPON: WeaponProfile = {
  id: "mw_plain_toward",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
};

/** A hand-built attacker — legitimate here because the attacker's OWN identity carries none of
 * the freezes under test (the defender, `m1`, is the real spawnMech'd Ace/Flying carrier). A very
 * high attackBonus makes the HIT arm deterministic without needing to know the defender's real
 * (spawn-derived) evasion number. */
function attacker(id: string, pos: NonNullable<Combatant["pos"]>, over: Partial<Combatant["base"]> = {}): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    pos,
    base: { maxHp: 10, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 2, weapons: [PLAIN_WEAPON], allegiance: "pc", ...over },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
}

function resolved(r: ResolveResult) {
  if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
  return r;
}

function needsDecision(r: ResolveResult): NeedsDecision {
  if (r.kind !== "needs_decision") throw new Error(`expected needs_decision, got ${r.kind}`);
  return r;
}

/** A real electing (or not) Ace mech ("m1") plus a hand-built attacker ("a1"), both placed. */
function repositionArena(opts: { ace?: boolean; flightSystem?: boolean; elect?: boolean } = {}): EncounterState {
  const { elect = true, ...pilotOpts } = opts;
  const spawned = spawnMech({ combatantId: "m1", pilotData: acePilot("pB", pilotOpts), mechIdx: 0, compendium });
  if (!spawned.ok) throw new Error(`spawn failed: ${JSON.stringify(spawned)}`);
  let s = unwrap(applyEncounter(emptyEncounter("enc", "Arena", "2d-square"), { type: "add_combatant", actorId: "gm", combatant: { ...spawned.value, pos: squareCell(0, 0) } })).state;
  s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: attacker("a1", squareCell(10, 10)) })).state;
  s = unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: "m1" })).state;
  if (elect) s = electFlight(s, "m1");
  return s;
}

describe("Phase 4.3 Positive B / discriminating negative B1 — the on-miss reposition, observed at the applied step stream", () => {
  test("Positive B: a real, electing, flying Ace mech's on-miss reposition fires end to end (real resolve() attack pipeline)", () => {
    const s = repositionArena();
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // d20=1, attacker accuracy 0 — a guaranteed MISS against any real spawned evasion.
    const attack = (over: Partial<RequestAttack> = {}): RequestAttack => ({
      type: "request_attack",
      attacker: "a1",
      target: { kind: "unit", id: "m1" },
      weapon: PLAIN_WEAPON.id,
      accuracy: 0,
      ...over,
    });
    // This reaction is consent-gated, so reachability takes TWO real answers, not one: the
    // accept/decline consent halt (who = m1, the missed defender), then the spatial direction
    // halt. This file's job stays reachability, not re-proving the two-prompt SHAPE (that's
    // `talents/ace.1.test.ts`'s job) — so the first halt is consumed generically via its own
    // `promptId`, never hardcoded.
    const first = needsDecision(
      resolve({ state: s, intent: attack(), input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay: MERGED, interactive: true } }),
    );
    const answered = attack({ choices: { [first.promptId]: "use" }, reactionToward: squareCell(2, 0) });
    const r = resolved(resolve({ state: s, intent: answered, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay: MERGED, interactive: true } }));
    const moved = r.steps.find((x) => x.op === "forced_move");
    expect(moved).toEqual({ op: "forced_move", target: "m1", from: squareCell(0, 0), to: squareCell(2, 0), distance: 2 });
  });

  test("Discriminating negative B1a: a HIT never fires the reposition, even while the mech is really flying", () => {
    const s = repositionArena();
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(true);

    // d20=19 (a guaranteed HIT against any real spawned evasion, and NOT a natural 20 — a crit
    // would double the damage dice and under-script this fixture), attacker accuracy 0,
    // attackBonus 2 (over-set on the hand-built attacker). 1d6 damage roll follows (value 3).
    // `interactive: false` — a real spawnMech'd mech (unlike the hand-built fixtures in
    // `talents/ace.1.test.ts`) carries the universal core Brace reaction, so an interactive HIT
    // against it halts on a SEPARATE `needs_decision` (the Brace offer) before this clause's own
    // on_miss gate is even reached. Irrelevant to what this arm proves (the on-miss reposition
    // never fires on a hit) — non-interactive resolves straight through without touching Brace.
    const attack: RequestAttack = { type: "request_attack", attacker: "a1", target: { kind: "unit", id: "m1" }, weapon: PLAIN_WEAPON.id, accuracy: 0 };
    // Padded with extra scripted draws: a real spawnMech'd mech's to-hit here resolves as a crit
    // (total 21 clears defense 9 by a wide margin), and the crit/damage/mitigation math draws a
    // couple more dice than the bare d20+1d6 the hand-built entry test fixture needed — the exact
    // count is irrelevant to what this arm proves, so it's over-supplied rather than pinned.
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource([19, 3, 3, 3, 3])), actorId: "atk", effects: { overlay: MERGED, interactive: false } }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });

  test("Discriminating negative B1b: a MISS does NOT fire the reposition when the mech never elected flight", () => {
    const s = repositionArena({ elect: false });
    expect(s.combatants.m1?.statuses.some((st) => st.name === "Flying")).toBe(false);

    const attack: RequestAttack = { type: "request_attack", attacker: "a1", target: { kind: "unit", id: "m1" }, weapon: PLAIN_WEAPON.id, accuracy: 0 };
    const r = resolved(resolve({ state: s, intent: attack, input: diceInputSource(scriptedDiceSource([1])), actorId: "atk", effects: { overlay: MERGED, interactive: true } }));
    expect(r.steps.some((x) => x.op === "forced_move")).toBe(false);
  });
});
