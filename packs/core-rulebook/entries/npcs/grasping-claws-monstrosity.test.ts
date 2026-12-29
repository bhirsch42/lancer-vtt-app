/**
 * Entry test — `npcf_grasping_claws_monstrosity` (Grasping Claws, Monstrosity, Trait — an OPTIONAL
 * MUTATION), Core p.325.
 *
 * RAW: "[rules text omitted]
 * ."
 *
 * THREE printed halves. **Two are genuinely mechanized here**, and the third is honestly absent
 * behind a loud advisory and a demand. What this file proves, and — as important — what it
 * MEASURES rather than asserts:
 *
 * 1. **GRAPPLE is an ATTACK in this engine, so the first half folds for real.** RAW p.72
 *    (`lancer-core-book.txt` line 3608) says "To GRAPPLE, choose an adjacent character and make a
 *    melee attack," and `resolve/weapons.ts`'s `MELEE_ACTION_ATTACKS.act_grapple` is a real
 *    `WeaponProfile` fired vs Evasion. `actionIdForAttackLike` maps it to the RAW verb
 *    `"grapple"`, which `foldAttackModifiers` hands to `scopeAttackModifiers` — exactly what
 *    `mod.attackScope` reads (`t_juggernaut:1`'s shipped `{ verb: "ram" }` precedent). The
 *    HULL contests in `refereeContestAction.ts` are Break Grapple and the same-Size dominance
 *    tiebreak, NOT the GRAPPLE action; RAW grants those no bonus and the verb scope pins that
 *    they get none.
 * 2. **The second half binds through `partner`, not through `has_status`.**
 *    `foldAttackModifiers` threads `partner: grapplePartner(state, attacker.id)` into
 *    `seedPilotModifiers`, and `combatantEffectIds` merges `npcFeatureEffectIds` into that same
 *    gather — so `target_is who: "partner"` means "the target is the character I am grappling"
 *    (`t_brawler:1`'s shipped precedent). The discriminating arm below attacks a character that
 *    IS Grappled but is grappling someone ELSE: a `has_status(target, "Grappled")` encoding
 *    would grant +1 there and this one must not.
 * 3. **The third half is unauthorable, not unwritten** — pinned as a live DISCLOSURE against the
 *    two real gates rather than argued: `applyBoost` rejects a Grappled carrier inside the pure
 *    domain reducer, and `checkReactionStatusLegality` rejects every reaction for a Grappled
 *    actor. Both still refuse with the trait fielded. Demand `overlay_legality_gate_exemption`.
 * 4. **Reachability.** Grasping Claws has no `base: true` in the fixture, so a bare
 *    `npcc_monstrosity` spawn does NOT carry it; `spawnNpc({ optionalFeatureIds: [...] })` puts
 *    it in `base.npcFeatureEffectIds`. Pinned against a real spawn, run through
 *    `verifyEntryCarrier`, and the WRONG vector (`equippedSystems`) pinned as rejected.
 * 5. **The advisories are LOUD by construction** — `foldModifiers` collects `mod.advisory` only
 *    on the ATTACKER side, and both clauses are attacker-side, so every un-automated half is
 *    named in `Resolved.warnings` on the very attacks where a GM needs to see it. (Contrast
 *    `npcf_defense_net_aegis`, whose target-side `mod.advisory` is deliberately swallowed.)
 * 6. **The envelope, both directions.** WIDER than RAW: a grapple a PC initiated ON the
 *    Monstrosity still grants the +1, because the engine's bind is mutual and only
 *    `StatusInstance.source` distinguishes the initiator (demand
 *    `has_status_from_source_ordinary_clause_threading`). And the degenerate stack — grappling a
 *    character already grappled — reads +2; pinned as observed, not suppressed.
 *
 * **Aimed red witnesses** (history in git at `4a83ea50`). Each advisory states a fact about the
 * attack it prints on, so two arms check that each advisory is suppressed where its own gate
 * excludes the attack ("VERB SCOPE covers the ADVISORY, not just the +1" and "the partner half's
 * advisory is CONDITION-gated too"). Mis-aiming clause 0's verb to `"ram"`, deleting clause 1's
 * partner condition, or deleting clause 0's `attackScope` each reddens the arms named for it. The
 * "WRONG carrier vector" arm reddens under the first two as well, because its second half also
 * drives a real grapple and asserts the +1 folds.
 *
 * No defect was found in this entry. The RAW re-read confirmed both bonuses are Accuracy to the
 * Monstrosity's own rolls (the book's glyph does not survive the `pdftotext` extraction; the v3
 * fixture's `effect` string spells out "+1 Accuracy" for both, and per `decisions/0122` the
 * fixture outranks the book on numbers), that neither is tier-scaled, and that the third printed
 * half is an exemption from two legality gates rather than a modifier.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  squareCell,
  type Combatant,
  type EncounterState,
  type StatusInstance,
  type ToHitStep,
  type WeaponProfile,
  weaponInstanceKey,
} from "@lancer-vtt/domain";
import {
  checkReactionStatusLegality,
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
  type Resolved,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { arena, combatant, loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_grasping_claws_monstrosity";
const CLAWS = "npcf_claws_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture. Grasping Claws is an OPTIONAL mutation
 * (`optionalClassMin`/`Max` are both 1 — the GM picks exactly one), so `optionalFeatureIds` is
 * what fields it; mirrors `npcf_spined_monstrosity`'s own spawn helper.
 *
 * `evasion`/`edef`/`armor` default to 0 so the scripted d20 always lands and the accuracy
 * arithmetic below is exact — this entry test is about the two accuracy folds, not the Monstrosity's
 * own defenses.
 */
function spawnRealMonstrosity(
  combatantId: string,
  opts: { claws?: boolean; statuses?: StatusInstance[]; pos?: Combatant["pos"] } = {},
): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!cls) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: cls,
    tier: 1,
    compendium,
    optionalFeatureIds: opts.claws === false ? [] : [ENTITY_ID],
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  return {
    ...r.value,
    base: { ...r.value.base, armor: 0, evasion: 0, edef: 0 },
    ...(opts.statuses ? { statuses: opts.statuses } : {}),
    pos: opts.pos ?? squareCell(0, 0),
  };
}

/** A mutual `Grappled` marker pair: `a` and `b` each point at the other, `source` = the grappler. */
function grappledWith(partner: string, source: string): StatusInstance {
  return { name: "Grappled", expiry: { kind: "until_removed" }, partner, source };
}

/** A plain PC mech with no defenses — the accuracy math below is about modifiers, not the roll. */
function prey(id: string, pos: Combatant["pos"], statuses: StatusInstance[] = []): Combatant {
  return combatant(id, { evasion: 0, edef: 0, armor: 0, attackBonus: 0, pos, statuses });
}

function toHitOf(r: Resolved): ToHitStep {
  const step = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!step) throw new Error("no to_hit step");
  return step;
}

/** The attacker-side accuracy bucket — excludes the weapon's own innate Accuracy and cover. */
const attackerAcc = (r: Resolved): number => toHitOf(r).statusAccuracy?.attacker ?? 0;

/** Only THIS entry's contributions, by carrier-id name — immune to Engaged/cover/weapon terms. */
const ourContributions = (r: Resolved) => (toHitOf(r).accuracyContributions ?? []).filter((c) => c.name === ENTITY_ID);

/** Drive one real attack. `weapon` is `act_grapple` for the GRAPPLE verb, or a real weapon's compendium id (named by its instance key). */
/** The attacker's instance key for a loadout weapon's compendium id; a built-in action id passes through. */
function loadoutKey(state: EncounterState, attacker: string, ref: string): string {
  const w = state.combatants[attacker]?.base.weapons?.find((x) => x.id === ref);
  return w ? weaponInstanceKey(w) : ref;
}

function attack(args: { state: EncounterState; attacker: string; target: string; weapon: string; overlay: Record<string, OverlayEntry>; dice?: number[] }): Resolved {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: args.attacker,
    target: { kind: "unit", id: args.target },
    weapon: loadoutKey(args.state, args.attacker, args.weapon),
    accuracy: 0,
  };
  return resolvedOrThrow(
    resolve({
      state: args.state,
      intent,
      input: diceInputSource(scriptedDiceSource(args.dice ?? [10, 4, 4, 4, 4, 4])),
      actorId: "authority",
      effects: { interactive: false, overlay: args.overlay },
    }),
  );
}

/**
 * Put `npcId` mid-turn. `activate_unit` gates on `activation.activeSide`, which starts on the PC
 * side, so the pc-side `pcId` must take and end a turn first — that is the whole trick, and it is
 * why this is a helper rather than a one-liner in each test.
 */
function activateNpc(state: EncounterState, npcId: string, pcId: string): EncounterState {
  let s = unwrap(applyEncounter(state, { type: "activate_unit", actorId: "gm", combatantId: pcId })).state;
  s = unwrap(applyEncounter(s, { type: "end_turn", actorId: "gm", combatantId: pcId })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: npcId })).state;
}

describe("npcf_grasping_claws_monstrosity — the shipped clause set", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped overlay entry schema-validates as TWO attacker-side modifier clauses: a grapple-VERB-scoped +1 and a partner-bound +1, each carrying an advisory naming the un-automated half", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          mod: {
            attackScope: { verb: "grapple" },
            attackerAccuracy: 1,
            advisory: expect.stringContaining("NOT AUTOMATED") as unknown as string,
          },
        },
        {
          kind: "modifier",
          condition: { op: "target_is", who: "partner" },
          mod: {
            attackerAccuracy: 1,
            advisory: expect.stringContaining("NOT AUTOMATED") as unknown as string,
          },
        },
      ],
    });
  });

  test("neither clause carries a `match` — RAW's second half says 'when attacking', with no ranged/melee/tech gate, and the FIRST half is scoped by `attackScope` (the modifier-side lever) rather than `match.verb` (the trigger-side twin)", () => {
    for (const clause of shipped.effects as { kind: string; match?: unknown }[]) {
      expect(clause.kind).toBe("modifier");
      expect(clause.match).toBeUndefined();
    }
  });

  test("both advisories name their demands verbatim, so a GM reading a warning can find the demand", () => {
    const [grappleHalf, partnerHalf] = shipped.effects as { mod: { advisory: string } }[];
    expect(grappleHalf!.mod.advisory).toContain("overlay_legality_gate_exemption");
    expect(partnerHalf!.mod.advisory).toContain("overlay_legality_gate_exemption");
    expect(partnerHalf!.mod.advisory).toContain("has_status_from_source_ordinary_clause_threading");
  });
});

describe("npcf_grasping_claws_monstrosity — reachability", () => {
  test("an OPTIONAL-mutation spawn carries it in npcFeatureEffectIds (Trait — never equippedSystems/weapons), and verifyEntryCarrier ACCEPTS it", () => {
    const mon = spawnRealMonstrosity("mon");
    expect(mon.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(mon.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect((mon.base.weapons ?? []).some((w: WeaponProfile) => w.id === ENTITY_ID)).toBe(false);
    expect(verifyEntryCarrier({ state: arena(mon), combatantId: "mon", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  /**
   * **`equippedSystems` is NOT the wrong vector to reach for here** — `npcf_defense_net_aegis` is
   * a `type: "System"` feature and legitimately rides it, and `verifyEntryCarrier`'s
   * single-carrier rule accepts either shape for an `npcf_*` id. `pilotEffectIds` is the vector
   * that is genuinely illegitimate for an NPC feature, and it is also the DANGEROUS one:
   * `combatantEffectIds` unions pilot/frame/gear/npc-feature ids into ONE list before the gather
   * runs, so an entry test injecting this id via `pilotEffectIds` would FIRE and read green while
   * proving nothing about a real spawned Monstrosity. Pinned, not hidden.
   */
  test("the WRONG carrier vector FAILS reachability — the same Monstrosity with the id moved to pilotEffectIds is rejected", () => {
    const raw = spawnRealMonstrosity("mon");
    const miscarried: Combatant = {
      ...raw,
      base: {
        ...raw.base,
        npcFeatureEffectIds: (raw.base.npcFeatureEffectIds ?? []).filter((id) => id !== ENTITY_ID),
        pilotEffectIds: [ENTITY_ID],
      },
    };
    const verdict = verifyEntryCarrier({ state: arena(miscarried), combatantId: "mon", entryId: ENTITY_ID });
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable — narrowing for the reason string below");
    expect(verdict.kind).toBe("npc_feature");
    expect(verdict.reason).toContain("npcFeatureEffectIds");

    // …and the lying fixture STILL folds — which is exactly why `verifyEntryCarrier` has to be
    // the gate rather than "the clause fired, so the carrier must be right."
    const shipped = loadEntry(ENTITY_ID);
    const state = arena(miscarried, prey("pc", squareCell(1, 0)));
    const r = attack({ state, attacker: "mon", target: "pc", weapon: "act_grapple", overlay: { ...SEED_OVERLAY, [ENTITY_ID]: shipped } });
    expect(attackerAcc(r)).toBe(1);
  });

  test("control: a BARE Monstrosity (no optionalFeatureIds) does not carry it at all — it is a mutation, not a base Trait", () => {
    const bare = spawnRealMonstrosity("mon", { claws: false });
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(bare), combatantId: "mon", entryId: ENTITY_ID }).ok).toBe(false);
  });
});

describe("npcf_grasping_claws_monstrosity — clause 0, '+1 Accuracy to GRAPPLE', through a real resolve()", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  /** mon at origin, an undefended pc adjacent — Grapple is a Threat-1 melee attack. */
  const duel = (): EncounterState => arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));

  function grappleAt(overlayIn: Record<string, OverlayEntry>, state: EncounterState = duel()): Resolved {
    return attack({ state, attacker: "mon", target: "pc", weapon: "act_grapple", overlay: overlayIn });
  }

  test("a REAL GRAPPLE (request_attack { weapon: 'act_grapple' }) folds +1 into the attacker-side accuracy bucket", () => {
    const state = duel();
    const r = grappleAt(overlay, state);
    // Non-vacuity: it really was the Grapple action resolved through the attack spine, and it hit.
    expect(toHitOf(r).result).toBe("hit");
    expect(attackerAcc(r)).toBe(1);
    expect(ourContributions(r)).toEqual([{ name: ENTITY_ID, carrier: "mon", side: "attacker", value: 1 }]);
    // …and the bind really landed, which is what makes clause 1 reachable at all next turn.
    const applied = unwrap(applyEncounter(state, r.command)).state;
    expect(applied.combatants.mon!.statuses.find((s) => s.name === "Grappled")?.partner).toBe("pc");
    expect(applied.combatants.pc!.statuses.find((s) => s.name === "Grappled")?.partner).toBe("mon");
  });

  test("control: without the entry in the overlay the SAME grapple folds nothing (honest degrade, not free-floating engine behavior)", () => {
    expect(attackerAcc(grappleAt(SEED_OVERLAY))).toBe(0);
    expect(ourContributions(grappleAt(SEED_OVERLAY))).toEqual([]);
  });

  test("VERB SCOPE, the discriminating arm: the Monstrosity's ordinary CLAWS attack on an un-grappled target folds NOTHING — `attackScope: { verb: 'grapple' }` really scopes", () => {
    const state = arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));
    const r = attack({ state, attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    // Non-vacuity: the claws really connected, and the weapon's OWN innate Accuracy 1 is still
    // there — so a `0` in the attacker bucket is a real strip, not a dead resolution.
    expect(toHitOf(r).result).toBe("hit");
    expect(toHitOf(r).statusAccuracy?.weapon).toBe(1);
    expect(attackerAcc(r)).toBe(0);
    expect(ourContributions(r)).toEqual([]);
  });

  test("VERB SCOPE, second arm: a RAM (the sibling melee control action, verb 'ram') folds nothing either", () => {
    const state = arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));
    const r = attack({ state, attacker: "mon", target: "pc", weapon: "act_ram", overlay });
    expect(attackerAcc(r)).toBe(0);
    expect(ourContributions(r)).toEqual([]);
  });

  test("the GRAPPLE half's advisory reaches Resolved.warnings — attacker-side advisories are pushed by attackModifiers.ts, unlike a target-side one", () => {
    const warning = grappleAt(overlay).warnings.find((w) => w.includes("GRASPING CLAWS, the GRAPPLE half"));
    expect(warning).toBeDefined();
    expect(warning).toContain("BOOST and take reactions while grappling");
    expect(warning).toContain("overlay_legality_gate_exemption");
  });

  /**
   * **The sibling of `npcf_natural_camouflage_monstrosity`'s fixed defect, pinned from the other
   * side.** That entry shipped an `advisory` on a clause whose text was FALSE on the attacks it
   * printed for. Here the text says "+1 Accuracy IS folded into THIS GRAPPLE", so it is only true
   * on a grapple — and the thing that keeps it true is that `advisory` is a member of
   * `ATTACK_SCOPED_FACETS` (`effects/modifiers.ts`), so `scopeAttackModifiers` deletes the text
   * along with the `attackerAccuracy` when the verb does not match. Nothing else in this file
   * observes that: the two VERB SCOPE arms above read only the accuracy bucket, and would stay
   * green while the advisory printed a false statement on every Claws swing.
   */
  test("VERB SCOPE covers the ADVISORY, not just the +1: an ordinary CLAWS attack prints NO 'GRAPPLE half' text — a verb mismatch strips `advisory` too, so the sentence is never false when it prints", () => {
    const state = arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));
    const r = attack({ state, attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    // Non-vacuity: the same warnings array DOES carry the text on a real grapple (the arm above).
    expect(r.warnings.some((w) => w.includes("GRASPING CLAWS, the GRAPPLE half"))).toBe(false);
  });
});

describe("npcf_grasping_claws_monstrosity — clause 1, '+1 when attacking targets GRAPPLED by it'", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  /** mon is grappling `pc`; `other`/`third` are a SEPARATE grappling pair standing next to mon. */
  function bound(): EncounterState {
    return arena(
      spawnRealMonstrosity("mon", { statuses: [grappledWith("pc", "mon")] }),
      prey("pc", squareCell(1, 0), [grappledWith("mon", "mon")]),
      prey("other", squareCell(0, 1), [grappledWith("third", "third")]),
      prey("third", squareCell(0, 2), [grappledWith("other", "third")]),
    );
  }

  test("attacking its OWN grapple partner with CLAWS folds +1 — the partner binding is real", () => {
    const r = attack({ state: bound(), attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    expect(toHitOf(r).result).toBe("hit");
    expect(attackerAcc(r)).toBe(1);
    expect(ourContributions(r)).toEqual([{ name: ENTITY_ID, carrier: "mon", side: "attacker", value: 1 }]);
  });

  /**
   * **The arm this clause exists to pass, and the one a `has_status(target, "Grappled")` encoding
   * would fail.** `other` IS Grappled — genuinely, with a live partner ref — but it is grappling
   * `third`, not the Monstrosity. RAW says "targets GRAPPLED by it"; a bare status read would
   * hand out +1 against every wrestling pair on the map.
   */
  test("DISCRIMINATOR: attacking a DIFFERENT character that is Grappled with SOMEONE ELSE folds NOTHING", () => {
    const state = bound();
    // Non-vacuity: the victim really carries a live Grappled marker, so a status read would fire.
    expect(state.combatants.other!.statuses.find((s) => s.name === "Grappled")?.partner).toBe("third");
    const r = attack({ state, attacker: "mon", target: "other", weapon: CLAWS, overlay });
    expect(toHitOf(r).result).toBe("hit");
    expect(attackerAcc(r)).toBe(0);
    expect(ourContributions(r)).toEqual([]);
  });

  test("control: an UNGRAPPLED Monstrosity attacking an ungrappled target folds nothing — `partner` is unresolved, and absent-means-false", () => {
    const state = arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));
    const r = attack({ state, attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    expect(ourContributions(r)).toEqual([]);
  });

  test("control: without the entry in the overlay, the same bound attack folds nothing", () => {
    const r = attack({ state: bound(), attacker: "mon", target: "pc", weapon: CLAWS, overlay: SEED_OVERLAY });
    expect(attackerAcc(r)).toBe(0);
  });

  test("no ranged/melee/tech gate: a TECH attack on its own grapple partner ALSO folds +1 — RAW says 'when attacking', full stop", () => {
    const intent = {
      type: "request_attack",
      attacker: "mon",
      target: { kind: "unit", id: "pc" },
      tech: true,
      weapon: "act_invade",
      accuracy: 0,
    } as RequestAttack;
    const r = resolvedOrThrow(
      resolve({ state: bound(), intent, input: diceInputSource(scriptedDiceSource([15, 4, 4, 4])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    expect(toHitOf(r).vs).toBe("edef"); // it really was a tech attack…
    expect(ourContributions(r)).toEqual([{ name: ENTITY_ID, carrier: "mon", side: "attacker", value: 1 }]);
  });

  /**
   * The condition-gated twin of the verb-scope advisory arm in the clause-0 block. Clause 1's text
   * asserts a FACT about the attack it rides ("this attack's target IS the Monstrosity's own bound
   * grapple partner"), so it must not print when the target is not the partner. `gatherModifiersAt`
   * drops a `condition`-false modifier whole — text included — but nothing else in this file
   * measures that: the DISCRIMINATOR and ungrappled-control arms above read only the accuracy
   * bucket and `accuracyContributions`, both of which would stay at zero while the false sentence
   * printed.
   */
  test("the partner half's advisory is CONDITION-gated too: attacking a character grappled with SOMEONE ELSE prints NO 'grappled-target half' text", () => {
    const state = bound();
    const r = attack({ state, attacker: "mon", target: "other", weapon: CLAWS, overlay });
    expect(r.warnings.some((w) => w.includes("GRASPING CLAWS, the grappled-target half"))).toBe(false);
    // …and the same is true with no grapple in play at all.
    const loose = arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(1, 0)));
    const r2 = attack({ state: loose, attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    expect(r2.warnings.some((w) => w.includes("GRASPING CLAWS, the grappled-target half"))).toBe(false);
  });

  test("the partner half's advisory reaches Resolved.warnings and names BOTH of its demands", () => {
    const r = attack({ state: bound(), attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    const warning = r.warnings.find((w) => w.includes("GRASPING CLAWS, the grappled-target half"));
    expect(warning).toBeDefined();
    expect(warning).toContain("has_status_from_source_ordinary_clause_threading");
    expect(warning).toContain("overlay_legality_gate_exemption");
  });
});

describe("npcf_grasping_claws_monstrosity — the envelope, both directions", () => {
  const shipped = loadEntry(ENTITY_ID);
  const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

  /**
   * WIDER than RAW, and disclosed rather than papered over: RAW says "GRAPPLED **by it**", but a
   * Lancer grapple is MUTUAL — both parties carry `Grappled` pointing at each other, and only
   * `StatusInstance.source` records who initiated. `has_status` with `source: "carrier"` is the predicate that
   * reads it, and lint rule 4 is right that it threads no `carrierSource` on a `modifier` clause
   * (it would read unconditionally false), so the initiator direction is a demand, not a clause.
   */
  test("ENVELOPE, WIDER than RAW: a grapple the PC initiated ON the Monstrosity still grants the +1", () => {
    const state = arena(
      spawnRealMonstrosity("mon", { statuses: [grappledWith("pc", "pc")] }), // source: "pc" — the PC grabbed IT
      prey("pc", squareCell(1, 0), [grappledWith("mon", "pc")]),
    );
    expect(state.combatants.mon!.statuses[0]!.source).toBe("pc"); // non-vacuity: the PC really is the grappler
    const r = attack({ state, attacker: "mon", target: "pc", weapon: CLAWS, overlay });
    expect(ourContributions(r)).toEqual([{ name: ENTITY_ID, carrier: "mon", side: "attacker", value: 1 }]);
  });

  test("ENVELOPE, the degenerate stack: firing GRAPPLE at a character it is ALREADY grappling folds BOTH clauses, +2", () => {
    const state = arena(
      spawnRealMonstrosity("mon", { statuses: [grappledWith("pc", "mon")] }),
      prey("pc", squareCell(1, 0), [grappledWith("mon", "mon")]),
    );
    const r = attack({ state, attacker: "mon", target: "pc", weapon: "act_grapple", overlay });
    expect(attackerAcc(r)).toBe(2);
    expect(ourContributions(r)).toHaveLength(2);
    expect(ourContributions(r).every((c) => c.value === 1)).toBe(true);
  });
});

describe("npcf_grasping_claws_monstrosity — DISCLOSURE: the third half is unauthorable, and both gates still refuse", () => {
  /**
   * WHEN THESE TWO TESTS GO RED, THAT IS GOOD NEWS: `overlay_legality_gate_exemption` landed.
   * Flip them to the granted form and drop the demand + both advisory paragraphs.
   */
  test("DISCLOSURE (demand overlay_legality_gate_exemption): a GRAPPLING Monstrosity carrying the trait STILL cannot Boost — `applyBoost` rejects on Grappled inside the pure domain reducer, which reads no overlay", () => {
    const mon = spawnRealMonstrosity("mon", { statuses: [grappledWith("pc", "mon")] });
    const state = activateNpc(arena(mon, prey("pc", squareCell(1, 0), [grappledWith("mon", "mon")])), "mon", "pc");

    // Non-vacuity: the trait IS fielded on this exact combatant.
    expect(state.combatants.mon!.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    const boosted = applyEncounter(state, { type: "boost", actorId: "gm", combatantId: "mon" });
    expect(boosted.ok).toBe(false);
    if (boosted.ok) throw new Error("unreachable — narrowing for the message below");
    expect(String(boosted.error)).toContain("Grappled");

    // The control that proves this test can distinguish: the SAME Monstrosity, ungrappled, Boosts.
    const free = activateNpc(arena(spawnRealMonstrosity("mon"), prey("pc", squareCell(3, 0))), "mon", "pc");
    expect(applyEncounter(free, { type: "boost", actorId: "gm", combatantId: "mon" }).ok).toBe(true);
  });

  test("DISCLOSURE (demand overlay_legality_gate_exemption): a GRAPPLING Monstrosity carrying the trait STILL cannot take reactions — `checkReactionStatusLegality` rejects on Grappled and reads no overlay", () => {
    const state = arena(
      spawnRealMonstrosity("mon", { statuses: [grappledWith("pc", "mon")] }),
      prey("pc", squareCell(1, 0), [grappledWith("mon", "mon")]),
    );
    const verdict = checkReactionStatusLegality(state, "mon");
    expect(verdict.ok).toBe(false);
    if (verdict.ok) throw new Error("unreachable — narrowing for the message below");
    expect(String(verdict.error)).toContain("Grappled");

    // Control: ungrappled, the same Monstrosity may react.
    expect(checkReactionStatusLegality(arena(spawnRealMonstrosity("mon")), "mon").ok).toBe(true);
  });
});
