/**
 * Entry test — `npcf_tempered_hide_monstrosity` (Monstrosity, Trait, OPTIONAL MUTATION), Core p.325.
 *
 * RAW: "[rules text omitted]
 * , energy, and [rules text omitted]
 *
 * ."
 *
 * The entry is a PARTIAL mechanization and this file is written to prove exactly which half is
 * real. Three `kind:"modifier"` clauses fold a genuinely-typed Resistance through a real
 * `resolve()` attack's mitigation, each gated on a GM-stamped marker AND on the absence of
 * "Hide Breached"; one `kind:"action"` clause is the GM console that plants those markers. What
 * is NOT automated is the half-HP threshold — `StatPredicate` compares a stat to a LITERAL
 * number only, never to `maxHp`, and the Monstrosity's maxHp is 14/16/18 by tier. This entry test
 * therefore ships a NAMED CONTROL for that gap (`sits at exactly half HP and STILL resists`)
 * rather than leaving the reader to assume the rule is enforced.
 *
 * **Real carrier, not an injection.** `npcf_tempered_hide_monstrosity` is `type: "Trait"` in the
 * purchased v3 fixture, so a real `spawnNpc`'d Monstrosity carries it in
 * `base.npcFeatureEffectIds` — verified directly and through
 * `verifyEntryCarrier`. It is an OPTIONAL mutation (no `base: true` in the fixture), so every
 * spawn here passes `optionalFeatureIds: [ENTITY_ID]`; a control test pins that a spawn WITHOUT
 * that flag does not carry the feature at all, because forgetting it would make every assertion
 * below read a clean, silent `resisted: false`.
 *
 * The fixture Monstrosity's own tier-1 armor is 1 and its tier-1 maxHp is 14 (both probed
 * against the real spawn and pinned below), so the halving arithmetic is
 * `ceil((preMitigation - 1) / 2)` — Armor subtracted first, then halved and rounded up
 * (`resolve/damage.ts`'s `mitigate`). With a scripted 5 on the damage d6 that is 2 resisted vs
 * 4 unresisted, which is what every attack assertion here reads.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  emptyEncounter,
  type Combatant,
  type DamageStep,
  type EncounterState,
  type StatusAddStep,
  type StatusRemoveStep,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  enumerateActions,
  resolve,
  resolveActivate,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  verifyEntryCarrier,
  type LoadedOverlay,
  type NpcClassBlock,
} from "@lancer-vtt/rules";
import type { RequestActivate, RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { loadEntry, resolvedOrThrow } from "../_helpers/test-helpers";

const ENTITY_ID = "npcf_tempered_hide_monstrosity";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");

const KINETIC_MARK = "Tempered Hide: Kinetic";
const ENERGY_MARK = "Tempered Hide: Energy";
const EXPLOSIVE_MARK = "Tempered Hide: Explosive";
const BREACH_MARK = "Hide Breached";

/** The three physical damage types RAW offers, and the weapon id each is fired with below. */
const TYPED_WEAPONS = {
  kinetic: "w_probe_kinetic",
  energy: "w_probe_energy",
  explosive: "w_probe_explosive",
} as const;
type PhysicalType = keyof typeof TYPED_WEAPONS;

function marker(name: string): Combatant["statuses"][number] {
  return { name, expiry: { kind: "until_removed" } };
}

/** Load the v3 fixture ONCE per call site that needs a compendium (the pack's entry tests never share module state). */
function v3(): { pack: ReturnType<typeof loadPackFromZip>; compendium: Compendium; monstrosity: NpcClassBlock } {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const monstrosity = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_monstrosity");
  if (!monstrosity) throw new Error("npcc_monstrosity not found in the v3 fixture — fixture regression");
  return { pack, compendium, monstrosity };
}

/**
 * Spawn a REAL Monstrosity off the purchased v3 fixture — never a synthetic stand-in.
 * `optionalFeatureIds` is load-bearing: Tempered Hide is an OPTIONAL mutation, so omitting it
 * spawns a Monstrosity that does not carry the feature at all (pinned by its own control test).
 */
function spawnRealMonstrosity(opts: { id?: string; tier?: 1 | 2 | 3; statuses?: Combatant["statuses"]; hp?: number; withFeature?: boolean } = {}): Combatant {
  const { id = "beast", tier = 1, statuses = [], hp, withFeature = true } = opts;
  const { compendium, monstrosity } = v3();
  const r = spawnNpc({
    combatantId: id,
    npcClass: monstrosity,
    tier,
    compendium,
    ...(withFeature ? { optionalFeatureIds: [ENTITY_ID] } : {}),
  });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_monstrosity: ${r.error}`);
  const spawned = r.value;
  return {
    ...spawned,
    statuses,
    ...(hp === undefined ? {} : { current: { ...spawned.current, hp } }),
  };
}

function weapon(id: string, type: PhysicalType): WeaponProfile {
  return { id, name: id, damage: { count: 1, sides: 6, bonus: 0, type }, ap: false, overkill: false, reliable: 0 };
}

/** A bare hostile (pc-side) mech carrying one 1d6 weapon of each physical damage type. */
function hostileMech(id: string): Combatant {
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc",
      maxHp: 15,
      maxHeat: 6,
      armor: 0,
      evasion: 8,
      edef: 8,
      speed: 4,
      size: 1,
      attackBonus: 0,
      weapons: [weapon(TYPED_WEAPONS.kinetic, "kinetic"), weapon(TYPED_WEAPONS.energy, "energy"), weapon(TYPED_WEAPONS.explosive, "explosive")],
    },
    current: { hp: 15, heat: 0 },
    statuses: [],
  };
}

function arena(...cs: Combatant[]): EncounterState {
  let s = emptyEncounter("enc", "Arena");
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return s;
}

/**
 * Fire one 1d6 attack of `dtype` at the Monstrosity through a real `resolve()` and return the
 * damage step. Evasion is forced to 0 so the scripted d20 of 10 always hits and never crits.
 */
function attackBeast(beast: Combatant, overlay: LoadedOverlay, dtype: PhysicalType): DamageStep {
  const attacker = hostileMech("attacker");
  const defender: Combatant = { ...beast, base: { ...beast.base, evasion: 0 } };
  const state = arena(defender, attacker);
  const intent: RequestAttack = {
    type: "request_attack",
    attacker: attacker.id,
    target: { kind: "unit", id: defender.id },
    weapon: TYPED_WEAPONS[dtype],
    accuracy: 0,
  };
  const r = resolvedOrThrow(
    resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }),
  );
  const damage = r.steps.find((s): s is DamageStep => s.op === "damage");
  if (!damage) throw new Error(`no damage step in resolved steps for a ${dtype} attack`);
  if (damage.dtype !== dtype) throw new Error(`fired the wrong weapon: expected ${dtype}, got ${damage.dtype}`);
  return damage;
}

const activate = (choice: string): RequestActivate => ({
  type: "request_activate",
  actor: "beast",
  action: ENTITY_ID,
  choices: { [ENTITY_ID]: choice },
});

function fireConsole(beast: Combatant, overlay: LoadedOverlay, choice: string) {
  const state = arena(beast);
  const r = resolvedOrThrow(
    resolveActivate({ state, intent: activate(choice), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
  );
  return {
    adds: r.steps.filter((s): s is StatusAddStep => s.op === "status_add").map((s) => s.status),
    removes: r.steps.filter((s): s is StatusRemoveStep => s.op === "status_remove").map((s) => s.status),
    warnings: r.warnings,
    steps: r.steps,
  };
}

const shipped = loadEntry(ENTITY_ID);
const overlay: LoadedOverlay = { ...SEED_OVERLAY, [ENTITY_ID]: shipped };

// ── the artifact itself ───────────────────────────────────────────────────────────────

describe("npcf_tempered_hide_monstrosity — the shipped artifact", () => {
  test("the shipped overlay entry schema-validates as one free `choose` console + three marker-gated typed-Resistance modifiers", () => {
    // An args object rather than four positional params — `CODE_STYLE.md`'s hard-gated
    // oxlint `max-params` (3) rule applies to test helpers too.
    const pairOption = (o: { id: string; label: string; keep: readonly [string, string]; drop: string }) => ({
      id: o.id,
      label: o.label,
      effect: [
        { op: "add_status" as const, status: o.keep[0], target: "self" as const, until: { kind: "until_removed" as const } },
        { op: "add_status" as const, status: o.keep[1], target: "self" as const, until: { kind: "until_removed" as const } },
        { op: "remove_status" as const, status: o.drop, target: "self" as const },
        { op: "remove_status" as const, status: BREACH_MARK, target: "self" as const },
      ],
    });
    const resistanceClause = (mark: string, dtype: PhysicalType) => ({
      kind: "modifier" as const,
      condition: {
        op: "and" as const,
        preds: [
          { op: "has_status" as const, who: "self" as const, status: mark },
          { op: "not" as const, pred: { op: "has_status" as const, who: "self" as const, status: BREACH_MARK } },
        ],
      },
      mod: { resistance: [dtype] },
    });

    expect(shipped.id).toBe(ENTITY_ID);
    expect(shipped.effects).toHaveLength(4);
    const action = shipped.effects[0];
    if (action?.kind !== "action") throw new Error("clause 0 is not the `kind:\"action\"` console");
    expect(action.activation).toBe("free");
    expect(action.effect).toHaveLength(2);
    expect(action.effect[0]?.op).toBe("advisory");

    const choose = action.effect[1];
    if (choose?.op !== "choose") throw new Error("clause 0's second atom is not a `choose`");
    expect(choose.prompt).toBe(ENTITY_ID);
    expect(choose.options).toEqual([
      pairOption({ id: "kinetic_energy", label: choose.options[0]?.label ?? "", keep: [KINETIC_MARK, ENERGY_MARK], drop: EXPLOSIVE_MARK }),
      pairOption({ id: "kinetic_explosive", label: choose.options[1]?.label ?? "", keep: [KINETIC_MARK, EXPLOSIVE_MARK], drop: ENERGY_MARK }),
      pairOption({ id: "energy_explosive", label: choose.options[2]?.label ?? "", keep: [ENERGY_MARK, EXPLOSIVE_MARK], drop: KINETIC_MARK }),
      {
        id: "breach",
        label: choose.options[3]?.label ?? "",
        effect: [{ op: "add_status" as const, status: BREACH_MARK, target: "self" as const, until: { kind: "until_removed" as const } }],
      },
      {
        id: "restore",
        label: choose.options[4]?.label ?? "",
        effect: [{ op: "remove_status" as const, status: BREACH_MARK, target: "self" as const }],
      },
    ]);

    expect(shipped.effects.slice(1)).toEqual([
      resistanceClause(KINETIC_MARK, "kinetic"),
      resistanceClause(ENERGY_MARK, "energy"),
      resistanceClause(EXPLOSIVE_MARK, "explosive"),
    ]);
  });

  test("RAW's three legal pairs are the ONLY configurations offered — 'any two of three' is enforced by construction, not by GM discipline", () => {
    const action = shipped.effects[0];
    if (action?.kind !== "action") throw new Error("clause 0 is not the console");
    const choose = action.effect[1];
    if (choose?.op !== "choose") throw new Error("no `choose` atom");
    const pairs = choose.options.filter((o) => o.id !== "breach" && o.id !== "restore");
    expect(pairs.map((o) => o.id)).toEqual(["kinetic_energy", "kinetic_explosive", "energy_explosive"]);
    // Each pair plants exactly TWO markers and retires the third — never one, never all three.
    for (const option of pairs) {
      const adds = option.effect.filter((a) => a.op === "add_status");
      const drops = option.effect.filter((a) => a.op === "remove_status" && a.status !== BREACH_MARK);
      expect(adds).toHaveLength(2);
      expect(drops).toHaveLength(1);
    }
  });
});

// ── reachability ──────────────────────────────────────────────────────────────────────

describe("npcf_tempered_hide_monstrosity — reachability against a REAL spawn", () => {
  test("a REAL spawned Monstrosity carries the feature in base.npcFeatureEffectIds (never equippedSystems/weapons), and verifyEntryCarrier ACCEPTS it", () => {
    const beast = spawnRealMonstrosity();
    expect(beast.base.npcFeatureEffectIds).toContain(ENTITY_ID);
    expect(beast.base.equippedSystems?.some((s) => s.id === ENTITY_ID)).toBeFalsy();
    expect(beast.base.weapons?.some((w) => w.id === ENTITY_ID)).toBeFalsy();
    expect(verifyEntryCarrier({ state: arena(beast), combatantId: "beast", entryId: ENTITY_ID })).toEqual({ ok: true, kind: "npc_feature" });
  });

  test("the tier-1 stat facts this file's arithmetic depends on, pinned against the real spawn rather than assumed", () => {
    const beast = spawnRealMonstrosity();
    expect(beast.base.armor).toBe(1);
    expect(beast.base.maxHp).toBe(14); // ⇒ RAW's "half of its total HP or less" is 7 at tier 1.
    expect(beast.current.hp).toBe(14);
    expect(beast.base.maxStructure).toBe(1); // ⇒ "if it has any STRUCTURE" is satisfied for as long as it lives.
  });

  test("the half-HP threshold really does move with tier — which is why it cannot be a literal in the clause (demand `stat_vs_stat_predicate`)", () => {
    expect([1, 2, 3].map((t) => spawnRealMonstrosity({ tier: t as 1 | 2 | 3 }).base.maxHp)).toEqual([14, 16, 18]);
  });

  test("control: Tempered Hide is an OPTIONAL mutation — a spawn WITHOUT optionalFeatureIds does not carry it at all", () => {
    const plain = spawnRealMonstrosity({ withFeature: false });
    expect(plain.base.npcFeatureEffectIds).not.toContain(ENTITY_ID);
    expect(verifyEntryCarrier({ state: arena(plain), combatantId: "beast", entryId: ENTITY_ID }).ok).toBe(false);
  });
});

// ── the GM console (the `kind:"action"` clause) ───────────────────────────────────────

describe("npcf_tempered_hide_monstrosity — the GM console is a real, fireable bar row", () => {
  test("enumerateActions surfaces exactly ONE row for this entry: a resolvable, Free, activate-route granted row", () => {
    const beast = spawnRealMonstrosity();
    const { compendium } = v3();
    const rows = enumerateActions({ combatant: beast, compendium, overlay, state: arena(beast) }).filter((d) => d.id.startsWith(ENTITY_ID));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: ENTITY_ID, source: "granted", category: "GRANTED", route: "activate", cost: "Free", resolvable: true, conditionUnmet: false });
  });

  test("the row is labelled with the feature's compendium name, not its raw id (no blurb)", () => {
    // `actionRegistry.ts`'s `pilotEffectDisplay` tries a talent-rank lookup, then a `core_bonus`
    // lookup, then an `npc_feature` lookup (the v3 fixture holds `{name: "Tempered Hide", …}` for
    // this exact id), then honest-degrades to the bare id. A non-System `npcf_*` entry carrying a
    // `kind:"action"` clause with NO compendium `actions[]` reaches that path. The npc_feature arm
    // takes the name only; the feature's `effect` prose is not surfaced as a blurb.
    const beast = spawnRealMonstrosity();
    const { compendium } = v3();
    const row = enumerateActions({ combatant: beast, compendium, overlay, state: arena(beast) }).find((d) => d.id === ENTITY_ID);
    expect(row?.name).toBe("Tempered Hide");
    expect(row?.blurb).toBeUndefined();
  });

  test("choose 'kinetic_energy' on a clean Monstrosity: plants exactly the two markers, retires nothing it was not carrying", () => {
    const r = fireConsole(spawnRealMonstrosity(), overlay, "kinetic_energy");
    expect(r.adds).toEqual([KINETIC_MARK, ENERGY_MARK]);
    expect(r.removes).toEqual([]);
  });

  test("re-picking a different pair swaps the configuration: 'energy_explosive' over a Kinetic+Energy hide adds Explosive and retires Kinetic", () => {
    const beast = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(ENERGY_MARK)] });
    const r = fireConsole(beast, overlay, "energy_explosive");
    expect(r.adds).toEqual([EXPLOSIVE_MARK]); // Energy was already carried — the re-add is an idempotent no-op.
    expect(r.removes).toEqual([KINETIC_MARK]);
  });

  test("choose 'breach' stamps the Hide Breached marker; choose 'restore' lifts it", () => {
    expect(fireConsole(spawnRealMonstrosity(), overlay, "breach").adds).toEqual([BREACH_MARK]);
    const breached = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(BREACH_MARK)] });
    const restored = fireConsole(breached, overlay, "restore");
    expect(restored.removes).toEqual([BREACH_MARK]);
    expect(restored.adds).toEqual([]);
  });

  test("control: 'restore' on an unbreached Monstrosity is an idempotent no-op — no status steps at all", () => {
    const r = fireConsole(spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK)] }), overlay, "restore");
    expect(r.adds).toEqual([]);
    expect(r.removes).toEqual([]);
  });

  test("picking a pair also clears a standing Hide Breached — reconfiguring a breached hide re-tempers it in one step", () => {
    const beast = spawnRealMonstrosity({ statuses: [marker(BREACH_MARK)] });
    const r = fireConsole(beast, overlay, "kinetic_explosive");
    expect(r.adds).toEqual([KINETIC_MARK, EXPLOSIVE_MARK]);
    expect(r.removes).toEqual([BREACH_MARK]);
  });

  test("the advisory reaches the GM: every activation surfaces the two un-automated halves by name in `warnings`", () => {
    const r = fireConsole(spawnRealMonstrosity(), overlay, "breach");
    const advisory = r.warnings.find((w) => w.includes("TEMPERED HIDE is GM-DRIVEN"));
    expect(advisory).toBeDefined();
    expect(advisory).toContain("half of its total HP or less");
    expect(advisory).toContain(BREACH_MARK);
    expect(advisory).toContain("ANY TWO");
  });
});

// ── the Resistance fold: a REAL attack, per damage type ───────────────────────────────

describe("npcf_tempered_hide_monstrosity — the Resistance folds through a real attack, and ONLY for the marked types", () => {
  const RESISTED = 2; // ceil((5 - armor 1) / 2)
  const UNRESISTED = 4; // 5 - armor 1

  /** RAW's three legal pairs → which of the three damage types each does and does not resist. */
  const PAIRS: { pick: string; marks: string[]; resists: PhysicalType[]; ignores: PhysicalType }[] = [
    { pick: "kinetic_energy", marks: [KINETIC_MARK, ENERGY_MARK], resists: ["kinetic", "energy"], ignores: "explosive" },
    { pick: "kinetic_explosive", marks: [KINETIC_MARK, EXPLOSIVE_MARK], resists: ["kinetic", "explosive"], ignores: "energy" },
    { pick: "energy_explosive", marks: [ENERGY_MARK, EXPLOSIVE_MARK], resists: ["energy", "explosive"], ignores: "kinetic" },
  ];

  for (const { pick, marks, resists, ignores } of PAIRS) {
    test(`configured '${pick}': ${resists.join(" + ")} are halved, ${ignores} is NOT — the wrong vector must fail`, () => {
      const beast = spawnRealMonstrosity({ statuses: marks.map(marker) });
      for (const dtype of resists) {
        const d = attackBeast(beast, overlay, dtype);
        expect(d.resisted).toBe(true);
        expect(d.preMitigation).toBe(5);
        expect(d.final).toBe(RESISTED);
      }
      const missed = attackBeast(beast, overlay, ignores);
      expect(missed.resisted).toBe(false);
      expect(missed.final).toBe(UNRESISTED);
    });
  }

  test("a SINGLE marker resists only its own type — the three clauses are independent, not an all-damage grant", () => {
    const cases: [string, PhysicalType][] = [
      [KINETIC_MARK, "kinetic"],
      [ENERGY_MARK, "energy"],
      [EXPLOSIVE_MARK, "explosive"],
    ];
    for (const [mark, own] of cases) {
      const beast = spawnRealMonstrosity({ statuses: [marker(mark)] });
      expect(attackBeast(beast, overlay, own).resisted).toBe(true);
      for (const other of ["kinetic", "energy", "explosive"] as PhysicalType[]) {
        if (other === own) continue;
        expect(attackBeast(beast, overlay, other).resisted).toBe(false);
      }
    }
  });

  test("control: an UNCONFIGURED Monstrosity (entry live, no markers stamped) resists nothing — the entry never over-grants before the GM picks", () => {
    const beast = spawnRealMonstrosity();
    for (const dtype of ["kinetic", "energy", "explosive"] as PhysicalType[]) {
      const d = attackBeast(beast, overlay, dtype);
      expect(d.resisted).toBe(false);
      expect(d.final).toBe(UNRESISTED);
    }
  });

  test("control: with the entry ABSENT from the overlay the same markers do nothing — this entry is what folds, not the status names", () => {
    const beast = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(ENERGY_MARK)] });
    const d = attackBeast(beast, SEED_OVERLAY, "kinetic");
    expect(d.resisted).toBe(false);
    expect(d.final).toBe(UNRESISTED);
  });

  test("applied for real: HP drops by exactly the resisted amount through the reducer", () => {
    const raw = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(ENERGY_MARK)] });
    const defender: Combatant = { ...raw, base: { ...raw.base, evasion: 0 } };
    const attacker = hostileMech("attacker");
    const state = arena(defender, attacker);
    const intent: RequestAttack = {
      type: "request_attack",
      attacker: attacker.id,
      target: { kind: "unit", id: defender.id },
      weapon: TYPED_WEAPONS.kinetic,
      accuracy: 0,
    };
    const r = resolvedOrThrow(
      resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive: false, overlay } }),
    );
    const applied = unwrap(applyEncounter(state, r.command));
    expect(applied.state.combatants[defender.id]!.current.hp).toBe(defender.current.hp - RESISTED);
  });
});

// ── the breach gate, and the honest control for the half it does NOT automate ─────────

describe("npcf_tempered_hide_monstrosity — the breach marker suppresses every Resistance clause", () => {
  test("Hide Breached suppresses the Resistance for EVERY configured type at once", () => {
    const beast = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(ENERGY_MARK), marker(BREACH_MARK)] });
    for (const dtype of ["kinetic", "energy"] as PhysicalType[]) {
      const d = attackBeast(beast, overlay, dtype);
      expect(d.resisted).toBe(false);
      expect(d.final).toBe(4);
    }
  });

  test("clearing Hide Breached restores it — RAW's 'regains RESISTANCE when its HP returns to full', driven by the console", () => {
    const breached = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK), marker(BREACH_MARK)], hp: 14 });
    expect(attackBeast(breached, overlay, "kinetic").resisted).toBe(false);
    const state = arena(breached);
    const r = resolvedOrThrow(
      resolveActivate({ state, intent: activate("restore"), input: diceInputSource(scriptedDiceSource([])), actorId: "authority", effects: { overlay } }),
    );
    const after = unwrap(applyEncounter(state, r.command)).state.combatants.beast!;
    expect(attackBeast(after, overlay, "kinetic").resisted).toBe(true);
  });

  test("CONTROL FOR THE UNAUTHORED HALF: at exactly half HP (7 of 14) with no Hide Breached stamped, the Monstrosity STILL resists — the threshold is GM-driven, not engine-enforced", () => {
    // RAW: "[rules text omitted]." This is
    // the demand `stat_vs_stat_predicate` — `StatPredicate.value` is a literal
    // `number`, so `hp <= maxHp/2` cannot be written down for a creature whose maxHp is 14/16/18
    // by tier and moves again under any template. The advisory tells the GM to stamp
    // "Hide Breached" by hand. This test pins the CURRENT, honest behaviour so nobody reads the
    // entry as enforcing the printed threshold.
    const halved = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK)], hp: 7 });
    expect(halved.base.maxHp).toBe(14);
    expect(attackBeast(halved, overlay, "kinetic").resisted).toBe(true);
  });

  test("CONTROL FOR THE UNAUTHORED HALF: even at 1 HP the Resistance holds until the GM stamps Hide Breached — then it drops", () => {
    const dying = spawnRealMonstrosity({ statuses: [marker(KINETIC_MARK)], hp: 1 });
    expect(attackBeast(dying, overlay, "kinetic").resisted).toBe(true);
    const stamped: Combatant = { ...dying, statuses: [...dying.statuses, marker(BREACH_MARK)] };
    expect(attackBeast(stamped, overlay, "kinetic").resisted).toBe(false);
  });
});
