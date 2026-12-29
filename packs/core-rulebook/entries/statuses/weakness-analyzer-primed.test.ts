/**
 * Entry test — `Weakness Analyzer Primed` (status marker, engine-internal — NOT a RAW-named
 * condition; Core p.318, the Specter's Weakness Analyzer System). Planted by
 * `npcf_weakness_analyzer_specter`'s turn-start clause only while the Specter starts the turn
 * Hidden (see that entry's own entry test).
 *
 * RAW: "…[rules text omitted]
 * ." Two independent clauses, both gated on the attacker carrying the marker
 * AND currently Hidden: a `modifier` (+1 Accuracy, folded pre-roll) and a `triggered` on-crit
 * rider (+1d6 kinetic).
 *
 * **WHOSE crit doubles the rider, and what this entry test actually observes.** Core p.64 doubles all
 * damage dice from each source, and a rider is its own source — but Core p.281 carves NPCs out of
 * the doubling mechanic, so `interpretExtraDamage` doubles a rider only when the attacker's
 * `Combatant.kind !== "npc"` (`decisions/0172`). **This entry test's attacker is the generic `_helpers`
 * fixture, which defaults to `kind: "mech"`** — so the rider DOES double here, and the crit case
 * below asserts the doubled draw. That is the honest reading of this fixture, not of the shipped
 * NPC carrier: in play the Specter is spawned as `kind: "npc"` and its rider adds ONE die. This
 * entry test's subject is the clause pair's GATING (marker + Hidden), which is carrier-agnostic.
 *
 * **The NPC carve-out is witnessed separately, on a REAL spawn** — the second `describe` block at
 * the bottom of this file. It has to be: a hand-built `_helpers` fixture cannot fail on the
 * behaviour D2 names, because it never spawns an NPC at all, and per
 * `docs/agents/memories/test-evidence-discipline.md` a test that cannot fail on the behaviour it
 * names is not evidence about it. That block spawns a Veteran-templated Specter through
 * `spawnNpc` (Veteran is what CLEARS `base.noCrits` — a base NPC cannot crit at all, so a
 * base-NPC fixture would witness nothing; `spawn.test.ts`'s `noCrits clears by template identity`
 * test is the pin) and asserts the rider draws ONE die.
 *
 * **The `+{1/2/3}` Accuracy is authored as a flat tier-1 literal (`attackerAccuracy: 1`), not
 * `{TIER}`-bound.** The entry module's doc comment carries the finding: `ModifierContribution
 * .attackerAccuracy` is a plain `NumberOrTemplate`, not `MagnitudeOrTemplate` — `TierScaledAmount`
 * (Phase 3.4) doesn't reach this facet. Recorded as demand `modifier_facet_tier_binding`, not
 * fixed here. This entry test proves the literal that IS shipped, not the untiered ideal.
 *
 * The GATING half is not tied to a real NPC spawn — the modifier/trigger pair is carrier-agnostic
 * once the status is carried, so a generic fixture combatant (this pack's `_helpers` convention)
 * is the right fixture there, mirroring every other status-only entry test in this pack. Only the
 * attacker-KIND carve-out needs a real spawn, and only that block pays for one.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { weaponInstanceKey, type Combatant, type DamageStep, type ToHitStep, type WeaponProfile } from "@lancer-vtt/domain";
import { diceInputSource, resolve, scriptedDiceSource, SEED_OVERLAY, spawnNpc, type NpcClassBlock, type OverlayEntry, type Resolved } from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { arena, combatant, resolvedOrThrow } from "../_helpers/test-helpers";
import { loadEntry } from "../_helpers/test-helpers";

const ENTITY_ID = "Weakness Analyzer Primed";

const KINETIC_WEAPON: WeaponProfile = {
  id: "mw_plain_kinetic",
  name: "Plain Kinetic Weapon",
  type: "Rifle",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 10 }],
};

function toHitOf(r: Resolved): ToHitStep {
  const s = r.steps.find((s): s is ToHitStep => s.op === "to_hit");
  if (!s) throw new Error("no to_hit step");
  return s;
}

function damageStepsOf(r: Resolved): DamageStep[] {
  return r.steps.filter((s): s is DamageStep => s.op === "damage");
}

/** Fire A's weapon at B, scripting the full draw sequence for one attack. */
function fireAt(overlay: Record<string, OverlayEntry>, attackerStatuses: Combatant["statuses"], dice: number[]): Resolved {
  const state = arena(
    combatant("A", { weapons: [KINETIC_WEAPON], statuses: attackerStatuses, attackBonus: 2 }),
    combatant("B", { allegiance: "npc", evasion: 0 }),
  );
  const intent: RequestAttack = { type: "request_attack", attacker: "A", target: { kind: "unit", id: "B" }, weapon: KINETIC_WEAPON.id, accuracy: 0 };
  return resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource(dice)), actorId: "authority", effects: { overlay } }));
}

const HIDDEN_AND_PRIMED: Combatant["statuses"] = [
  { name: "Hidden", expiry: { kind: "until_removed" } },
  { name: "Weakness Analyzer Primed", expiry: { kind: "turn", edge: "end", who: "source" }, source: "A" },
];
const PRIMED_ONLY: Combatant["statuses"] = [{ name: "Weakness Analyzer Primed", expiry: { kind: "turn", edge: "end", who: "source" }, source: "A" }];

describe("Weakness Analyzer Primed — +1 Accuracy and +1d6-on-crit, both gated on the attacker BEING Hidden", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("the shipped entry schema-validates as a Hidden-gated modifier plus a Hidden-gated on-crit rider", () => {
    expect(shipped).toEqual({
      id: ENTITY_ID,
      effects: [
        {
          kind: "modifier",
          condition: { op: "has_status", who: "attacker", status: "Hidden" },
          mod: { attackerAccuracy: 1 },
        },
        {
          kind: "triggered",
          on: "attack",
          match: { family: "attack", crit: true },
          condition: { op: "and", preds: [{ op: "attacker_is", who: "self" }, { op: "has_status", who: "self", status: "Hidden" }] },
          effect: [{ op: "extra_damage", dice: { count: 1, sides: 6 }, dtype: "kinetic", target: "target" }],
        },
      ],
    });
  });

  test("POSITIVE: attacker carries the marker AND is Hidden — the +1 Accuracy folds into a real, non-crit attack", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // d20=5 (low, keeps total well under 20 regardless of the accuracy die's face) + accuracy
    // pool draw (1 die, since attackerAccuracy:1) + the weapon's own non-crit 1d6 damage draw.
    const r = fireAt(overlay, HIDDEN_AND_PRIMED, [5, 3, 4]);
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    expect(toHit.accuracy).toBeGreaterThan(0);
    expect(toHit.result).toBe("hit"); // not a crit — the rider must not fire
    expect(damageStepsOf(r)).toHaveLength(1); // weapon damage only, no rider
  });

  test("NEGATIVE: attacker carries the marker but is NOT Hidden — no Accuracy bonus at all", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // No accuracy pool draw at all (the modifier's condition fails, so no dice are added
    // to the roll) — d20 + the weapon's own 1d6 damage draw is the whole budget.
    const r = fireAt(overlay, PRIMED_ONLY, [5, 4]);
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
    expect(toHit.accuracy).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1);
  });

  test("POSITIVE CRIT: attacker carries the marker AND is Hidden, a genuine crit (total >= 20) — the rider adds a SECOND 1d6 kinetic damage step, crit-doubled for this mech-kind fixture", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    // d20=20 + attackBonus 2 + a positive accuracy die (>=1) is >=23 regardless of its face —
    // guaranteed crit. Dice budget: d20, accuracy-pool d6, the weapon's own crit-doubled 1d6
    // (draws 2, keeps the higher), then the rider's own crit-doubled 1d6 (also draws 2, keeps
    // the higher — this fixture's attacker is a mech; see the header). Scripted 2-then-6 for the
    // rider on purpose: an undoubled rider would take only the 2, and the `dice[0] === 6` lookup
    // below would find nothing.
    const r = fireAt(overlay, HIDDEN_AND_PRIMED, [20, 4, 5, 3, 2, 6]);
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit");
    expect(toHit.statusAccuracy?.attacker).toBe(1);
    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    const rider = damages.find((d) => d.dice?.length === 1 && d.dice[0] === 6);
    expect(rider).toBeDefined();
    expect(rider).toMatchObject({ dtype: "kinetic", final: 6, crit: true });
  });

  test("control: without the entity in the overlay, the same Hidden+Primed attacker gets nothing at all (honest degrade)", () => {
    const r = fireAt(SEED_OVERLAY, HIDDEN_AND_PRIMED, [5, 4]);
    const toHit = toHitOf(r);
    expect(toHit.statusAccuracy?.attacker ?? 0).toBe(0);
    expect(damageStepsOf(r)).toHaveLength(1);
  });
});

/** The purchased v3 NPC fixture — the same pack `npcf_weakness_analyzer_specter`'s entry test spawns from. */
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

/**
 * Spawn a REAL tier-1 Specter through `spawnNpc`, Veteran-templated and fielding Weakness
 * Analyzer, then hand it the two statuses its own turn-start clause would have planted.
 *
 * **Every argument here is load-bearing:**
 * - `templateIds: ["npct_veteran"]` — Veteran is one of the two ids in `spawn/npc.ts`'s
 *   `NOCRIT_CLEAR_TEMPLATES`, so the spawn leaves `base.noCrits` UNSET and `toHit.ts`'s
 *   `isCrit = isHit && total >= 20 && !noCrits` can fire. A base or Elite Specter has
 *   `noCrits: true` and cannot crit at all, so it would witness nothing about doubling.
 * - `optionalFeatureIds: [...]` — Weakness Analyzer is an OPTIONAL Specter feature, not a base
 *   one (measured; see `npcf_weakness_analyzer_specter`'s entry test header).
 * - Hidden + the marker — both of the rider clause's condition gates, held open.
 */
function spawnVeteranSpecter(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const specterClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_specter");
  if (!specterClass) throw new Error("npcc_specter not found in the v3 fixture — fixture regression");
  const r = spawnNpc({
    combatantId: "S",
    npcClass: specterClass,
    tier: 1,
    compendium,
    templateIds: ["npct_veteran"],
    optionalFeatureIds: ["npcf_weakness_analyzer_specter"],
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_specter: ${r.error}`);
  return {
    ...r.value,
    statuses: [
      { name: "Hidden", expiry: { kind: "until_removed" } },
      { name: ENTITY_ID, expiry: { kind: "turn", edge: "end", who: "source" }, source: "S" },
    ],
  };
}

describe("Weakness Analyzer Primed on a REAL spawned NPC — Core p.281, an NPC's crit does NOT double the rider", () => {
  const shipped = loadEntry(ENTITY_ID);

  test("fixture preconditions: the spawned Specter is kind 'npc', Veteran cleared noCrits, and it fields Weakness Analyzer", () => {
    const specter = spawnVeteranSpecter();
    // The discriminator the gate actually reads (`decisions/0172` D3) — NOT `noCrits`, NOT
    // `allegiance`. Pinned here so a spawn-adapter change that stopped stamping `kind: "npc"`
    // fails loudly instead of silently turning the case below into a doubling test.
    expect(specter.kind).toBe("npc");
    // If Veteran ever stopped clearing this, the attack below could not crit and the whole case
    // would pass vacuously. `spawn.test.ts`'s "noCrits clears by template identity" is the pin.
    expect(specter.base.noCrits).toBeUndefined();
    expect(specter.templateIds).toEqual(["npct_veteran"]);
    expect(specter.base.equippedSystems?.some((s) => s.id === "npcf_weakness_analyzer_specter")).toBe(true);
  });

  test("THE CARVE-OUT: a Veteran Specter's genuine crit adds the +1d6 rider exactly ONCE — one die, crit:false on the rider's own step", () => {
    const overlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };
    const specter = spawnVeteranSpecter();
    const state = arena(specter, combatant("B", { evasion: 0 }));
    const sword = weaponInstanceKey(specter.base.weapons!.find((w) => w.id === "npcf_monowire_sword_specter")!);
    const intent: RequestAttack = { type: "request_attack", attacker: "S", target: { kind: "unit", id: "B" }, weapon: sword, accuracy: 0 };
    // Draw order: d20=20, the marker's accuracy-pool d6=4, then the rider's own 1d6. The
    // Monowire Sword's own damage is FROZEN FLAT by `freezeNpcWeapon` ({count:0, sides:0,
    // bonus:5}), so the weapon path draws nothing at all and `crit: true` on it is already a
    // no-op — p.281's first bullet, honoured with no code (`decisions/0172`).
    //
    // **The rider's script is [2, 6], LOW die first, and that is the whole point.** An UNDOUBLED
    // rider draws once and takes the 2 (`final: 2`). A doubled rider would draw both, keep the
    // higher, and report `final: 6, crit: true` — a different, visible number rather than a
    // stream-starvation throw. Witnessed red: deleting `&& attackerKind !== "npc"` from
    // `interpretExtraDamage`'s gate turns this test red on exactly that diff.
    const r = resolvedOrThrow(resolve({ state, intent, input: diceInputSource(scriptedDiceSource([20, 4, 2, 6])), actorId: "authority", effects: { overlay } }));
    const toHit = toHitOf(r);
    expect(toHit.result).toBe("crit"); // never let this case pass vacuously on a non-crit
    expect(toHit.statusAccuracy?.attacker).toBe(1);

    const damages = damageStepsOf(r);
    expect(damages).toHaveLength(2);
    const [weapon, rider] = damages;
    // The NPC weapon's own flat damage, untouched by any of this.
    expect(weapon).toMatchObject({ dtype: "kinetic", dice: [], bonus: 5, final: 5 });
    // The rider: ONE die, the low one, and the step honestly records that it was not doubled.
    expect(rider!.dice).toEqual([2]);
    expect(rider).toMatchObject({ dtype: "kinetic", final: 2, crit: false });
  });
});
