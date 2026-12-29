/**
 * Entry test — `npcf_guardian_aegis` (Aegis, Trait), Core p.287.
 *
 * RAW: "[rules text omitted] hard cover."
 * (The purchased v3 fixture's own `effect` string drops the word "Adjacent"; `decisions/0122`
 * makes the BOOK the authority on what a rule MEANS, and every other printed GUARDIAN — Drake
 * p.157, Bastion p.294, Goliath p.299 — carries "Adjacent".)
 *
 * What this file proves:
 *
 * **Real carrier, not an injection.** `npcf_guardian_aegis` is `type: "Trait"` with NO
 * `base: true` flag in the v3 fixture — an OPTIONAL feature (the book prints GUARDIAN under the
 * Aegis's OPTIONAL SYSTEMS column). So a bare tier-1 `npcc_aegis` spawn does NOT carry it, and
 * `spawnNpc({ optionalFeatureIds: ["npcf_guardian_aegis"] })` puts it in
 * `base.npcFeatureEffectIds`. Both halves are pinned below against a real
 * `spawnNpc`, and the carrier is run through `verifyEntryCarrier`.
 *
 * **Real vector.** The clause is `confer: "adjacent_allies_only"`, so it reaches the ALLY's own
 * to-hit fold through `gatherConferredModifiers` (`effects/loader.ts`), which walks
 * `CARRIER_VECTORS` — `npcFeatureEffectIds` included — over every OTHER same-side, footprint-
 * adjacent combatant and re-emits the clause bound to the ally. That gather is called on both
 * sides of `foldAttackModifiers`, so the contribution lands in the ally's `tgtMods` with
 * `AccuracyContribution.carrier === "aegis"` — asserted directly, so the test cannot pass off a
 * self-carried modifier as a conferred one.
 *
 * **The non-stacking floor is the interesting half.** RAW Core p.66: "[rules text omitted]
 *  a time – their benefits don't stack." So the entry is TWO
 * clauses gated on `AttackMatch.cover` (the target's settled cover degree): -2 when the ally is in no cover, -1 when it already has soft
 * cover (an upgrade to hard, not a stack), and NOTHING when it already has hard cover. The three
 * terrain cases below prove the ally lands at exactly -2 net in all three — never -3, never -4.
 *
 * **The honest half, loud.** THREE RAW conditions are NOT honoured: that the Aegis actually
 * stands on the line of fire, RAW's same-SIZE-or-smaller limit, and — the one that is a genuine
 * OVER-grant rather than a missing check — the SEEKING exemption. RAW Core p.65: "[rules text omitted]
 * "; tag text p.105; the golden rule at
 * p.12 uses this exact pair as its worked example of specific-beats-general. Guardian grants
 * COVER (Core p.66 names the trait in the same breath), so a SEEKING attack on the sheltering
 * ally should collect NOTHING from it — and it collects -2 anyway. The mechanism is the
 * counter-intuitive part and the `SEEKING` describe block below pins it: `foldAttackCover`
 * short-circuits on `isSeeking` and returns `degree: "none"` WITHOUT measuring the map, so
 * `match.cover` reads `"none"` for every SEEKING attack and the no-cover clause fires — even
 * when the ally is standing in hard terrain cover. It cannot be gated from an overlay clause
 * today: `AttackMatch` has no weapon-tag facet, `AttackEvent` carries none, the `Predicate`
 * union's only weapon-shaped arm reads the carrier's LOADOUT, and `attackScope` scopes by RAW
 * verb. Recorded as the `attack_match_weapon_tag` demand. All three conditions are named in the
 * clause's `spatialRiderDeferred`, and the last two tests prove that note really reaches the
 * resolution's `warnings` (prefixed `target: `) — `mod.advisory` would NOT have, because
 * `resolve/attackModifiers.ts` pushes only `atkMods.advisories`.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  squareCell,
  type Cell,
  type Combatant,
  type EncounterState,
  type ToHitStep,
  type WeaponProfile,
  customTerrainCell,
} from "@lancer-vtt/domain";
import {
  combatantRange,
  diceInputSource,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type NpcClassBlock,
  type OverlayEntry,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow, toHitStepOf } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_guardian_aegis";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/** A plain Range-10 rifle — a real ranged attack, so the cover gate admits it. */
const RIFLE: WeaponProfile = {
  id: "w_rifle",
  name: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

/** A threat-only blade — `isRangedAttack` reads it as melee, RAW's cover exemption. */
const BLADE: WeaponProfile = {
  id: "w_blade",
  name: "Blade",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "threat", val: 10 }],
};

/**
 * A Range-20 launcher carrying `tg_seeking` — RAW Core p.65/p.105: it ignores cover entirely.
 * The engine honours that (`foldAttackCover` short-circuits on `isSeeking`); this entry's
 * conferred clause does not, which is what the SEEKING block below pins.
 */
const SEEKER: WeaponProfile = {
  id: "w_seeker",
  name: "Seeking Missile",
  damage: { count: 1, sides: 6, bonus: 0, type: "explosive" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 20 }],
  tags: [{ id: "tg_seeking" }],
};

/**
 * Spawn a REAL Aegis (tier 1) off the purchased v3 fixture — never a synthetic stand-in.
 * Guardian is an OPTIONAL feature, so `optionalFeatureIds` is what fields it (mirrors
 * `npcf_weakness_analyzer_specter`'s and `npcf_pause_engine_bastion`'s entry tests).
 */
function spawnRealAegis(combatantId: string, opts: { guardian: boolean; pos?: Cell } = { guardian: true }): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const aegisClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_aegis");
  if (!aegisClass) throw new Error("npcc_aegis not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId,
    npcClass: aegisClass,
    tier: 1,
    compendium,
    ...(opts.guardian ? { optionalFeatureIds: [ENTITY_ID] } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_aegis: ${r.error}`);
  return opts.pos ? { ...r.value, pos: opts.pos } : r.value;
}

/** A placed Size-1 mech on the given side — the ally being defended, the shooter, or a bystander. */
function placed(id: string, pos: Cell, opts: { side: "pc" | "npc"; weapons?: WeaponProfile[] }): Combatant {
  const { side, weapons = [] } = opts;
  return {
    id,
    kind: side === "npc" ? "npc" : "mech",
    name: id,
    pos,
    base: { allegiance: side, maxHp: 20, maxHeat: 6, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons },
    current: { hp: 20, heat: 0 },
    statuses: [],
  };
}

/** A square arena with the given combatants plus `{cell, cover}` terrain (the `resolve.cover.test.ts` idiom). */
function arena(cs: Combatant[], terrain: Array<{ cell: Cell; cover: "soft" | "hard" }> = []): EncounterState {
  let s = emptyEncounter("enc", "Arena", "2d-square");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  for (const t of terrain) {
    s = unwrap(applyEncounter(s, { type: "set_terrain", actorId: "gm", cell: t.cell, terrain: customTerrainCell({ cover: t.cover }) })).state;
  }
  return s;
}

/**
 * The standard board: a pc-side SHOOTER at (0,0) with a rifle, an npc-side ALLY at (4,0), and a
 * real Guardian-carrying Aegis at (4,1) — footprint-adjacent to the ally, same side, and four
 * cells off the firing line so it can never itself be mistaken for the geometry's cover source
 * (an NPC has no `base.objectProfile`, so `objectContributions` ignores it entirely).
 */
function board(opts: { aegisPos?: Cell; guardian?: boolean; terrain?: Array<{ cell: Cell; cover: "soft" | "hard" }> } = {}): EncounterState {
  const aegis = spawnRealAegis("aegis", { guardian: opts.guardian ?? true, pos: opts.aegisPos ?? squareCell(4, 1) });
  return arena([placed("shooter", squareCell(0, 0), { side: "pc", weapons: [RIFLE, BLADE, SEEKER] }), placed("ally", squareCell(4, 0), { side: "npc" }), aegis], opts.terrain ?? []);
}

function fire(state: EncounterState, opts: { weapon?: string; target?: string; overlay?: Record<string, OverlayEntry> } = {}) {
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: "shooter",
    target: { kind: "unit", id: opts.target ?? "ally" },
    weapon: opts.weapon ?? RIFLE.id,
    accuracy: 0,
  };
  return resolvedOrThrow(
    resolve({
      state,
      intent,
      // Generously scripted: d20, then up to two difficulty d6, then the damage d6.
      input: diceInputSource(scriptedDiceSource([18, 3, 4, 5, 6, 2, 5, 1])),
      actorId: "authority",
      effects: { interactive: false, overlay: opts.overlay ?? OVERLAY },
    }),
  );
}

const SHIPPED = loadEntry(ENTITY_ID);
const OVERLAY: Record<string, OverlayEntry> = { ...SEED_OVERLAY, [ENTITY_ID]: SHIPPED };

/** Net accuracy the two folded buckets contribute, cover term included — RAW's total Difficulty. */
function netCoverTerms(t: ToHitStep): number {
  return (t.statusAccuracy?.cover ?? 0) + (t.statusAccuracy?.target ?? 0);
}

describe("npcf_guardian_aegis — the shipped clause", () => {
  test("the shipped overlay entry schema-validates as TWO ally-exclusive confer'd cover clauses (-2 in the open, -1 upgrading soft; nothing over hard)", () => {
    expect(SHIPPED).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          confer: "adjacent_allies_only",
          match: { family: "attack", ranged: true, cover: "none" },
          mod: {
            targetAccuracy: -2,
            spatialRiderDeferred: expect.stringContaining("DEFERRED SPATIAL HALF") as unknown as string,
          },
        },
        {
          kind: "modifier",
          confer: "adjacent_allies_only",
          match: { family: "attack", ranged: true, cover: "soft" },
          mod: {
            targetAccuracy: -1,
            spatialRiderDeferred: expect.stringContaining("UPGRADES") as unknown as string,
          },
        },
      ],
    });
    // No third clause: an ally already in HARD cover gets nothing from Guardian. RAW's
    // "benefits don't stack" floor is expressed as the ABSENCE of a match, so pin the count.
    expect(SHIPPED.effects).toHaveLength(2);
  });
});

describe("npcf_guardian_aegis — reachability (a real spawned Aegis, real carrier field)", () => {
  test("Guardian is an OPTIONAL feature: a bare tier-1 npcc_aegis spawn does NOT carry it", () => {
    const bare = spawnRealAegis("aegis", { guardian: false });
    expect(bare.base.npcFeatureEffectIds ?? []).not.toContain(ENTITY_ID);
    expect(bare.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    // …and the class's real base kit is what it does carry (pinned, not assumed).
    expect(bare.base.npcFeatureEffectIds).toContain("npcf_regenerative_shielding_aegis");
    expect(bare.base.size).toBe(1); // the SIZE the deferred hard-cover limit is measured against.
  });

  test("picked via optionalFeatureIds it rides base.npcFeatureEffectIds (never equippedSystems), and verifyEntryCarrier ACCEPTS it", () => {
    const aegis = spawnRealAegis("aegis", { guardian: true, pos: squareCell(4, 1) });
    expect(aegis.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(aegis.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    const state = arena([aegis]);
    expect(verifyEntryCarrier({ state, combatantId: "aegis", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });
});

describe("npcf_guardian_aegis — the conferred hard cover, through a real resolve()", () => {
  test("an adjacent ally in the OPEN, under a RANGED attack: -2 targetAccuracy, attributed to the AEGIS as carrier", () => {
    const t = toHitStepOf(fire(board()));
    expect(t.cover).toBeUndefined(); // the geometry itself sees no cover — the NPC is not an object.
    expect(t.statusAccuracy?.target).toBe(-2);
    const contrib = (t.accuracyContributions ?? []).filter((c) => c.name === ENTITY_ID);
    expect(contrib).toHaveLength(1);
    expect(contrib[0]!.carrier).toBe("aegis"); // conferred BY the Aegis, not self-carried by the ally.
    expect(contrib[0]!.side).toBe("target");
    expect(contrib[0]!.value).toBe(-2);
  });

  test("control: the SAME Aegis out of adjacency (9,9) confers nothing — real footprint geometry gates it", () => {
    const t = toHitStepOf(fire(board({ aegisPos: squareCell(9, 9) })));
    expect(t.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("control: a MELEE attack on the same board gets no cover term (RAW: melee ignores cover)", () => {
    const t = toHitStepOf(fire(board(), { weapon: BLADE.id }));
    expect(t.statusAccuracy?.target ?? 0).toBe(0);
    expect(t.cover).toBeUndefined();
  });

  test("control: ally-EXCLUSIVE — shooting the AEGIS ITSELF gets no Guardian term (confer: adjacent_allies_only never folds into its own carrier's defense)", () => {
    const t = toHitStepOf(fire(board(), { target: "aegis" }));
    expect(t.statusAccuracy?.target ?? 0).toBe(0);
  });

  test("control: a HOSTILE standing adjacent to the Aegis gets nothing — confer is same-side only", () => {
    const aegis = spawnRealAegis("aegis", { guardian: true, pos: squareCell(4, 1) });
    const state = arena([
      // The npc-side ally is the SHOOTER here, so it carries the rifle.
      placed("ally", squareCell(4, 0), { side: "npc", weapons: [RIFLE] }),
      placed("intruder", squareCell(5, 1), { side: "pc" }), // pc-side, footprint-adjacent to the npc-side Aegis.
      aegis,
    ]);
    expect(combatantRange(state, "aegis", "intruder")).toBe(1); // adjacency really holds — only the SIDE differs.
    const intent: RequestAttack = { type: "request_attack", attacker: "ally", target: { kind: "unit", id: "intruder" }, weapon: RIFLE.id, accuracy: 0 };
    const r = resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([18, 3, 4, 5, 6])), actorId: "authority", effects: { interactive: false, overlay: OVERLAY } }),
    );
    expect(toHitStepOf(r).statusAccuracy?.target ?? 0).toBe(0);
  });

  test("control: without the entry in the overlay, the same adjacent ally gets no cover term at all (honest degrade)", () => {
    const t = toHitStepOf(fire(board(), { overlay: SEED_OVERLAY }));
    expect(t.statusAccuracy?.target ?? 0).toBe(0);
    expect(netCoverTerms(t)).toBe(0);
  });
});

describe("npcf_guardian_aegis — RAW's cover-does-not-stack floor (Core p.66)", () => {
  test("ally in NO cover: total cover-derived Difficulty is exactly -2 (Guardian supplies the whole hard-cover term)", () => {
    const t = toHitStepOf(fire(board()));
    expect(t.statusAccuracy?.cover ?? 0).toBe(0);
    expect(t.statusAccuracy?.target).toBe(-2);
    expect(netCoverTerms(t)).toBe(-2);
  });

  test("ally already in SOFT terrain cover: Guardian UPGRADES it (-1 more), total exactly -2 — NOT -3", () => {
    const state = board({ terrain: [{ cell: squareCell(2, 0), cover: "soft" }] });
    const t = toHitStepOf(fire(state));
    expect(t.cover).toBe("soft");
    expect(t.statusAccuracy?.cover).toBe(-1);
    expect(t.statusAccuracy?.target).toBe(-1); // the cover:"soft" clause, not the cover:"none" one.
    expect(netCoverTerms(t)).toBe(-2);
  });

  test("ally already in HARD terrain cover: Guardian adds NOTHING, total exactly -2 — NOT -4", () => {
    // (3,0) is adjacent to the ally at (4,0) and on the line from (0,0) — RAW's hard-cover clause.
    const state = board({ terrain: [{ cell: squareCell(3, 0), cover: "hard" }] });
    const t = toHitStepOf(fire(state));
    expect(t.cover).toBe("hard");
    expect(t.statusAccuracy?.cover).toBe(-2);
    expect(t.statusAccuracy?.target ?? 0).toBe(0);
    expect(netCoverTerms(t)).toBe(-2);
    expect((t.accuracyContributions ?? []).some((c) => c.name === ENTITY_ID)).toBe(false);
  });
});

/**
 * SEEKING (Core p.65: "[rules text omitted]";
 * tag text p.105; the golden rule's own worked example, p.12). Guardian grants COVER, so RAW
 * gives a SEEKING attacker ZERO from it. This entry gives it -2 anyway, and CANNOT stop itself:
 * `AttackMatch` exposes no weapon-tag facet. These arms pin the divergence rather than pretending
 * it away — if a `weaponTag` match field (the `attack_match_weapon_tag` demand) ever lands and
 * this entry gates on it, arms 1-3 go red ON PURPOSE and are the checklist for updating it.
 */
describe("npcf_guardian_aegis — SEEKING is OVER-INCLUDED (disclosed divergence, Core p.65)", () => {
  test("the engine's OWN cover fold exempts Seeking — the baseline this entry then violates", () => {
    // Same board, same hard terrain, two weapons. The RIFLE eats terrain's -2; the SEEKER does not.
    const terrain = [{ cell: squareCell(3, 0), cover: "hard" as const }];
    const withRifle = toHitStepOf(fire(board({ terrain }), { overlay: SEED_OVERLAY }));
    expect(withRifle.cover).toBe("hard");
    expect(withRifle.statusAccuracy?.cover).toBe(-2);
    const withSeeker = toHitStepOf(fire(board({ terrain }), { weapon: SEEKER.id, overlay: SEED_OVERLAY }));
    expect(withSeeker.cover).toBeUndefined(); // `foldAttackCover` short-circuited on `isSeeking`.
    expect(withSeeker.statusAccuracy?.cover ?? 0).toBe(0); // RAW: a SEEKING attack collects no cover term.
  });

  test("DIVERGENCE 1 — in the open, a SEEKING attack still eats Guardian's conferred -2 (RAW: 0)", () => {
    const t = toHitStepOf(fire(board(), { weapon: SEEKER.id }));
    expect(t.cover).toBeUndefined();
    const contrib = (t.accuracyContributions ?? []).filter((c) => c.name === ENTITY_ID);
    expect(contrib).toHaveLength(1); // RAW-correct would be ZERO contributions here.
    expect(contrib[0]!.carrier).toBe("aegis");
    expect(contrib[0]!.value).toBe(-2);
    expect(netCoverTerms(t)).toBe(-2); // RAW: 0.
  });

  test("DIVERGENCE 2 — behind HARD terrain the leak is at its worst: RAW 0, engine -2, and the no-third-clause floor is bypassed", () => {
    // The whole point of authoring NO `cover: "hard"` clause is that an ally already in hard cover
    // gets nothing more from Guardian. A SEEKING attack defeats that reasoning from the other end:
    // `foldAttackCover` returns `"none"` without measuring, so the `cover: "none"` clause matches.
    const t = toHitStepOf(fire(board({ terrain: [{ cell: squareCell(3, 0), cover: "hard" }] }), { weapon: SEEKER.id }));
    expect(t.cover).toBeUndefined();
    expect(t.statusAccuracy?.cover ?? 0).toBe(0);
    expect(t.statusAccuracy?.target).toBe(-2); // the cover:"none" clause fired — against a target in HARD cover.
    expect(netCoverTerms(t)).toBe(-2); // RAW: 0.
  });

  test("DIVERGENCE 3 — behind SOFT terrain it is still the -2 clause, never the -1 upgrade clause", () => {
    const t = toHitStepOf(fire(board({ terrain: [{ cell: squareCell(2, 0), cover: "soft" }] }), { weapon: SEEKER.id }));
    expect(t.cover).toBeUndefined();
    const contrib = (t.accuracyContributions ?? []).filter((c) => c.name === ENTITY_ID);
    expect(contrib).toHaveLength(1);
    expect(contrib[0]!.value).toBe(-2); // NOT -1: the settled degree the match reads is "none", not "soft".
  });

  test("the divergence is DISCLOSED at the table: the GM warning names the SEEKING over-inclusion", () => {
    const note = fire(board(), { weapon: SEEKER.id }).warnings?.find(
      (w) => w.startsWith("target: ") && w.includes("Guardian (Aegis, Core p.287)"),
    );
    expect(note).toBeDefined();
    expect(note).toContain("OVER-INCLUSIVE AGAINST SEEKING");
    expect(note).toContain("a SEEKING weapon ignores cover entirely");
    expect(note).toContain("should get NOTHING from Guardian");
  });
});

describe("npcf_guardian_aegis — the deferred spatial half actually reaches the GM", () => {
  test("the resolution's warnings carry the target-side deferral note verbatim, naming BOTH unmechanized RAW conditions", () => {
    const r = fire(board());
    const note = r.warnings?.find((w) => w.startsWith("target: ") && w.includes("Guardian (Aegis, Core p.287)"));
    expect(note).toBeDefined();
    expect(note).toContain("does NOT verify the Aegis actually stands between the shooter and the ally");
    expect(note).toContain("same-SIZE-or-smaller");
  });

  test("control: no Guardian in the overlay ⇒ no such warning (the note rides the clause, not the engine)", () => {
    const r = fire(board(), { overlay: SEED_OVERLAY });
    expect((r.warnings ?? []).some((w) => w.includes("Guardian (Aegis, Core p.287)"))).toBe(false);
  });
});
