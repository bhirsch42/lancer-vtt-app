/**
 * Entry test — `t_bonded:2` (Bonded rank 2, Sundance), Intercede on NON-ATTACK damage
 * (`ll1-granted-reactions` Phase 5): "Trigger: You are adjacent your BONDMATE (pilot or mech) and
 * they take damage from a source within [rules text omitted]
 * ." The attack half lives in `bonded.2.test.ts`.
 *
 * One golden per emitter class with a positioned source (ruling 5), each through its real referee
 * path: Detonate Mine, a proximity mine, a botched Disarm, a bulldoze run-over, a Cataphract's
 * Trample (an authored `damage` atom), a Spined Monstrosity's riposte (a `damage` atom in an
 * attack's automatic clauses), a Hive Drone's tick (a `damage` atom in an `on:"aura"` clause), the Jockey Menu's Damage, a reactor meltdown, and dangerous terrain.
 * Each shows the offer reaching the protector, the protector taking the full pre-mitigation
 * amount against its own Armor, the Bondmate untouched, and the `intercede` reaction spent. The
 * Detonate Mine row carries the wrong-carrier set. A burn tick has no source and offers nothing
 * (below); nor does GM damage, which names none (`bonded.2.test.ts`).
 *
 * The fixture (coordinates relative to `at`): B (the Bondmate) at 0,0; C (the rank-2 carrier, Armor 2, bound to B) at 1,0, so
 * every share C takes reads 2 lower than B's would.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, test } from "bun:test";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import {
  applyEncounter,
  customTerrainCell,
  emptyEncounter,
  freshActivation,
  squareCell,
  TERRAFORMING_STATUS,
  type Cell,
  type Combatant,
  type EncounterCommand,
  type EncounterState,
  type WeaponProfile,
} from "@lancer-vtt/domain";
import {
  diceInputSource,
  jockeyAttachSteps,
  MELTDOWN_RESOURCE,
  refereeCommand,
  refereeDeployAction,
  refereeEndTurn,
  refereeIdentityAction,
  refereeMove,
  resolve,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnMine,
  spawnNpc,
  type NpcClassBlock,
  type RefereePlan,
} from "@lancer-vtt/rules";
import type { RequestAttack } from "@lancer-vtt/shared";
import { unwrap } from "@lancer-vtt/shared";
import { combatant, loadEntry } from "../_helpers/test-helpers";

const GM = "gm";
const V3_LCP = join(import.meta.dir, "..", "..", "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const OVERLAY = {
  ...SEED_OVERLAY,
  Bondmate: loadEntry("Bondmate"),
  "t_bonded:2": loadEntry("t_bonded:2"),
  npcf_trample_cataphract: loadEntry("npcf_trample_cataphract"),
  npcf_spined_monstrosity: loadEntry("npcf_spined_monstrosity"),
  ms_hive_drone: loadEntry("ms_hive_drone"),
};

/** Board coordinates, offset into the map's non-negative quadrant. */
const at = (x: number, y: number): Cell => squareCell(x + 5, y + 5);
const B_AT = at(0, 0);
const C_AT = at(1, 0);
const bondmateTo = (partner: string): Combatant["statuses"] => [{ name: "Bondmate", expiry: { kind: "until_removed" }, partner }];

type ProtectorOpts = { pos?: Cell; talents?: string[]; statuses?: Combatant["statuses"] };

/** B, and C bound to it with both Bonded ranks and Armor 2. */
function pair(opts: ProtectorOpts = {}): Combatant[] {
  return [
    combatant("B", { pos: B_AT, attackBonus: 0 }),
    combatant("C", { pos: opts.pos ?? C_AT, armor: 2, statuses: opts.statuses ?? bondmateTo("B"), pilotEffectIds: opts.talents ?? ["t_bonded:1", "t_bonded:2"] }),
  ];
}

function board(cs: Combatant[], setup: (s: EncounterState) => EncounterState = (s) => s): EncounterState {
  let s: EncounterState = { ...emptyEncounter("enc", "Arena", "2d-square"), mapRadius: 20 };
  for (const c of cs) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: c })).state;
  return setup(s);
}

const activate = (id: string) => (s: EncounterState) => unwrap(applyEncounter(s, { type: "activate_unit", actorId: GM, combatantId: id })).state;

/** Every command a plan applies, batches flattened. */
function commandsOf(plan: RefereePlan): EncounterCommand[] {
  const flat = (c: EncounterCommand): EncounterCommand[] => (c.type === "batch" ? c.commands.flatMap(flat) : [c]);
  return plan.entries.flatMap((e) => flat(e.command));
}

const spends = (plan: RefereePlan) => commandsOf(plan).filter((c) => c.type === "spend_reaction");
const hp = (plan: RefereePlan, id: string) => plan.finalState.combatants[id]!.current.hp;

/** The halt the unanswered run raises: C answers, under the emitter's own prompt id. */
function expectOfferToC(plan: RefereePlan, promptId: string): void {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toMatchObject({ who: "C", promptId, title: "Intercede" });
  expect(plan.needsDecision!.options.map((o) => o.id)).toEqual(["use", "decline"]);
}

/** C took `taken` (its own Armor 2 applied), B took nothing, and the `intercede` reaction is spent. */
function expectInterceded(plan: RefereePlan, taken: number): void {
  expect(plan.rejection).toBeUndefined();
  expect(plan.needsDecision).toBeUndefined();
  expect(hp(plan, "B")).toBe(20);
  expect(hp(plan, "C")).toBe(20 - taken);
  expect(spends(plan)).toEqual([{ type: "spend_reaction", actorId: GM, combatantId: "C", name: "intercede" }]);
  expect(plan.finalState.activation.reactionUses.C).toEqual({ intercede: 1 });
}

// ── Detonate Mine ─────────────────────────────────────────────────────────────────────────

/** D (the deployer, acting) at 0,4; an armed burst-1, 6-kinetic mine at -1,0 catches B and not C. */
function mineBoard(opts: ProtectorOpts = {}, extra: (s: EncounterState) => EncounterState = (s) => s): EncounterState {
  const mine = unwrap(spawnMine({ combatantId: "M", name: "M", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "D" }));
  return board([...pair(opts), combatant("D", { pos: at(0, 4) }), { ...mine, pos: at(-1, 0), mineProfile: { ...mine.mineProfile!, armed: true } }], (s) => extra(activate("D")(s)));
}

function detonate(state: EncounterState, choices?: Record<string, string>): RefereePlan {
  return refereeDeployAction(state, { type: "request_detonate_mine", actor: "D", target: "M", ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY });
}

const MINE_PROMPT = "C#mine.M#0:C";

describe("Intercede on a mine — Detonate Mine", () => {
  test("unanswered: the offer reaches C, the rank-2 carrier, and the plan applies nothing", () => {
    const plan = detonate(mineBoard());
    expectOfferToC(plan, MINE_PROMPT);
    expect(plan.entries).toEqual([]);
  });

  test("Use: C takes the full 6 against its own Armor 2, B takes nothing, intercede spent", () => {
    expectInterceded(detonate(mineBoard(), { [MINE_PROMPT]: "use" }), 4);
  });

  test("Decline: B takes the 6, nothing spent", () => {
    const plan = detonate(mineBoard(), { [MINE_PROMPT]: "decline" });
    expect(hp(plan, "B")).toBe(14);
    expect(hp(plan, "C")).toBe(20);
    expect(spends(plan)).toEqual([]);
  });

  describe("wrong carrier: no offer, so the burst resolves at once and B takes it", () => {
    const cases: [string, EncounterState][] = [
      ["C two spaces from B", mineBoard({ pos: at(2, 0) })],
      ["C with only rank 1", mineBoard({ talents: ["t_bonded:1"] })],
      ["C with no Bondmate", mineBoard({ statuses: [] })],
      ["C bound to someone else", mineBoard({ statuses: bondmateTo("D") })],
      ["C already interceded this round", mineBoard({}, (s) => ({ ...s, activation: { ...s.activation, reactionUses: { C: { intercede: 1 } } } }))],
      ["C's reaction already spent", mineBoard({}, (s) => ({ ...s, activation: { ...s.activation, reactionSlot: { C: 0 } } }))],
    ];
    for (const [name, state] of cases) {
      test(name, () => {
        const plan = detonate(state);
        expect(plan.needsDecision).toBeUndefined();
        expect(hp(plan, "B")).toBe(14);
        expect(spends(plan)).toEqual([]);
      });
    }
  });
});

describe("Intercede on a mine — the proximity trigger and a botched Disarm", () => {
  test("proximity: S walks next to the mine, the burst catches B, C intercedes", () => {
    const s = board([...pair(), combatant("S", { pos: at(-4, 0) })], activate("S"));
    const mine = unwrap(spawnMine({ combatantId: "M", name: "M", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "S" }));
    const state = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: { ...mine, pos: at(-1, 0), mineProfile: { ...mine.mineProfile!, armed: true } } })).state;
    const move = (choices?: Record<string, string>) =>
      refereeMove(state, { type: "request_move", combatantId: "S", to: at(-3, 0), path: [at(-4, 0), at(-3, 0)], ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expect(move().needsDecision).toBeUndefined(); // -3,0 is two from the mine: no trigger.
    const into = (choices?: Record<string, string>) =>
      refereeMove(state, { type: "request_move", combatantId: "S", to: at(-2, 0), path: [at(-4, 0), at(-3, 0), at(-2, 0)], ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });
    expectOfferToC(into(), MINE_PROMPT);
    expectInterceded(into({ [MINE_PROMPT]: "use" }), 4);
  });

  test("a botched Disarm: the burst catches B, C intercedes", () => {
    // D is adjacent to the mine at -1,1 and fails its SYSTEMS check (d20 = 1).
    const s = board([...pair(), combatant("D", { pos: at(-1, 1) })], activate("D"));
    const mine = unwrap(spawnMine({ combatantId: "M", name: "M", burstRadius: 1, damage: 6, damageType: "kinetic", deployedBy: "X" }));
    const state = unwrap(applyEncounter(s, { type: "add_combatant", actorId: GM, combatant: { ...mine, pos: at(-1, 0), mineProfile: { ...mine.mineProfile!, armed: true } } })).state;
    const disarm = (choices?: Record<string, string>) =>
      refereeDeployAction(state, { type: "request_disarm_mine", actor: "D", target: "M", ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([1]), overlay: OVERLAY });
    expectOfferToC(disarm(), MINE_PROMPT);
    expectInterceded(disarm({ [MINE_PROMPT]: "use" }), 4);
  });
});

// ── a bulldoze run-over ───────────────────────────────────────────────────────────────────

describe("Intercede on a bulldoze run-over", () => {
  // The rig at -2,0 drives through B to 2,0; C stands at 0,1, beside B and off the rig's lane.
  // The run-over rolls 2d6 = 4+5 = 9 once; B is still knocked back.
  const rig = { ...combatant("R", { pos: at(-2, 0), speed: 6 }), statuses: [{ name: TERRAFORMING_STATUS, expiry: { kind: "until_removed" as const } }] };
  const state = board([...pair({ pos: at(0, 1) }), rig], activate("R"));
  const drive = (choices?: Record<string, string>) =>
    refereeMove(state, { type: "request_move", combatantId: "R", to: at(2, 0), path: [-2, -1, 0, 1, 2].map((x) => at(x, 0)), ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([4, 5]), overlay: OVERLAY, checkpointConsumers: [] });
  const PROMPT = "C#bulldoze#0:C";

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(drive(), PROMPT);
  });

  test("Use: C takes 9 against its Armor 2; B takes nothing but is still knocked back", () => {
    const plan = drive({ [PROMPT]: "use" });
    expectInterceded(plan, 7);
    expect(plan.finalState.combatants.B!.pos).not.toEqual(B_AT);
  });

  test("Decline: B takes the 9", () => {
    const plan = drive({ [PROMPT]: "decline" });
    expect(hp(plan, "B")).toBe(11);
    expect(spends(plan)).toEqual([]);
  });
});

// ── an authored `damage` atom: Trample, and Spined's riposte ─────────────────────────────

function v3(): { pack: ReturnType<typeof loadPackFromZip>; compendium: Compendium } {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  return { pack, compendium: new Compendium([pack]) };
}

function spawnClass(id: string, classId: string, optionalFeatureIds: string[] = []): Combatant {
  const { pack, compendium } = v3();
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === classId)!;
  return unwrap(spawnNpc({ combatantId: id, npcClass: cls, tier: 1, compendium, optionalFeatureIds }));
}

describe("Intercede on a damage atom — a Cataphract's Trample", () => {
  // The Cataphract tramples through B (tier 1: 2 kinetic). C, at 0,1, sees the Cataphract.
  function trampleBoard(): EncounterState {
    const cataphract = { ...spawnClass("K", "npcc_cataphract"), pos: at(-2, 0) };
    const s = board([...pair({ pos: at(0, 1) }), cataphract]);
    const flipped = unwrap(applyEncounter(s, { type: "set_activation", actorId: GM, activation: freshActivation("npc") })).state;
    const plan = refereeCommand(flipped, { type: "activate_unit", actorId: GM, combatantId: "K" }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY });
    expect(plan.rejection).toBeUndefined();
    return plan.finalState;
  }
  const PROMPT = "C#damage.K#0:C";
  const trample = (state: EncounterState, choices?: Record<string, string>) =>
    refereeMove(state, { type: "request_move", combatantId: "K", to: at(2, 0), path: [-2, -1, 0, 1, 2].map((x) => at(x, 0)), ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(trample(trampleBoard()), PROMPT);
  });

  test("Use: the hit's witness names C, whose Armor 2 absorbs the 2; B takes nothing, intercede spent", () => {
    const plan = trample(trampleBoard(), { [PROMPT]: "use" });
    expectInterceded(plan, 0);
    const hits = commandsOf(plan).flatMap((c) => (c.type === "apply_resolved" ? c.steps.filter((st) => st.op === "damage") : []));
    expect(hits).toEqual([expect.objectContaining({ target: "C", preMitigation: 2, armor: 2, final: 0 })]);
  });

  test("Decline: B takes the 2", () => {
    const plan = trample(trampleBoard(), { [PROMPT]: "decline" });
    expect(hp(plan, "B")).toBe(18);
    expect(spends(plan)).toEqual([]);
  });
});

describe("Intercede on a damage atom — a Hive Drone's tick on entry", () => {
  // H (hostile, at -3,4) owns a hive at -3,0 whose Burst 2 reaches x -1. B walks in to -1,0; C, at -1,1, stays adjacent and sees H.
  function hiveBoard(): EncounterState {
    const drone: Combatant = {
      ...combatant("D", { kind: "drone", allegiance: "npc", pos: at(-3, 0) }),
      auraProfile: { radius: 2, facets: ["ally_soft_cover"] },
      deployedFrom: { combatantId: "H", entryId: "ms_hive_drone" },
    };
    return board([...pair({ pos: at(-1, 1) }), combatant("H", { allegiance: "npc", pos: at(-3, 4) }), drone], activate("B"));
  }
  const PROMPT = "C#damage.H#0:C";
  const walkIn = (choices?: Record<string, string>) =>
    refereeMove(hiveBoard(), { type: "request_move", combatantId: "B", to: at(-1, 0), ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY, checkpointConsumers: [] });

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(walkIn(), PROMPT);
  });

  test("Use: C takes the 1 AP, B takes nothing, intercede spent", () => {
    expectInterceded(walkIn({ [PROMPT]: "use" }), 1);
  });

  test("Decline: B takes the 1", () => {
    const plan = walkIn({ [PROMPT]: "decline" });
    expect(hp(plan, "B")).toBe(19);
    expect(spends(plan)).toEqual([]);
  });
});

describe("Intercede on a damage atom — a Spined Monstrosity's riposte to a melee hit", () => {
  // B hits the Monstrosity (at -1,0) with an axe; the riposte (tier 1: 1 AP kinetic) lands on B.
  const AXE: WeaponProfile = { id: "mw_test_axe", name: "Axe", damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" }, range: [{ kind: "threat", val: 1 }], ap: false, overkill: false, reliable: 0 };
  const mons = spawnClass("N", "npcc_monstrosity", ["npcf_spined_monstrosity"]);
  const state = board([{ ...combatant("B", { pos: B_AT, attackBonus: 0, weapons: [AXE] }) }, pair()[1]!, { ...mons, base: { ...mons.base, evasion: 0, armor: 0 }, pos: at(-1, 0) }], activate("B"));
  const PROMPT = "C#damage.N#0:C";
  const hit = (choices: Record<string, string>, interactive: boolean) => {
    const intent: RequestAttack = { type: "request_attack", attacker: "B", target: { kind: "unit", id: "N" }, accuracy: 0, choices };
    return resolve({ state, intent, input: diceInputSource(scriptedDiceSource([10, 5])), actorId: "authority", effects: { interactive, overlay: OVERLAY } });
  };

  test("unanswered: the offer reaches C", () => {
    const r = hit({}, true);
    expect(r).toMatchObject({ kind: "needs_decision", who: "C", promptId: PROMPT });
  });

  test("Use: the riposte lands on C (AP, so Armor doesn't help), B is untouched, intercede spent", () => {
    const r = hit({ [PROMPT]: "use" }, true);
    if (r.kind !== "resolved") throw new Error(`expected resolved, got ${r.kind}`);
    const ripostes = r.steps.filter((s) => s.op === "damage" && (s.target === "B" || s.target === "C"));
    expect(ripostes).toEqual([expect.objectContaining({ target: "C", preMitigation: 1, final: 1 })]);
    expect(r.reactionSpentBy).toEqual([{ combatantId: "C", name: "intercede" }]);
  });
});

// ── the Jockey Menu's Damage ──────────────────────────────────────────────────────────────

describe("Intercede on the Jockey Menu's Damage", () => {
  // P jockeys B, sharing its space, and picks Damage: 4 kinetic to the carrier.
  function jockeyBoard(): EncounterState {
    const s = board([...pair(), combatant("P", { kind: "pilot", pos: at(-1, 0) })], activate("P"));
    return unwrap(applyEncounter(s, { type: "apply_resolved", actorId: GM, steps: jockeyAttachSteps(s, "P", "B"), kind: "jockey" })).state;
  }
  const PROMPT = "C#jockey#0:C";
  const menu = (choices?: Record<string, string>) =>
    refereeIdentityAction(jockeyBoard(), { type: "request_jockey_menu", actor: "P", choice: "damage", ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([]), overlay: OVERLAY });

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(menu(), PROMPT);
  });

  test("Use: C takes the 4 against its Armor 2, B takes nothing, intercede spent", () => {
    expectInterceded(menu({ [PROMPT]: "use" }), 2);
  });
});

// ── a reactor meltdown ────────────────────────────────────────────────────────────────────

describe("Intercede on a reactor meltdown (after end_turn, the turn idle)", () => {
  // S melts down at -2,0 as its turn ends: BURST 2 catches B, not C. B fails the AGILITY save
  // (d20 = 1) and the 4d6 rolls 3s: 12 explosive.
  const melter = combatant("S", { pos: at(-2, 0), resources: { [MELTDOWN_RESOURCE]: 0 } });
  const state = board([...pair(), melter], activate("S"));
  const PROMPT = "C#meltdown.S#0:C";
  const end = (choices?: Record<string, string>) =>
    refereeEndTurn(state, { type: "request_end_turn", combatantId: "S", ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([1, 3, 3, 3, 3]), overlay: OVERLAY });

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(end(), PROMPT);
  });

  test("Use: C takes the 12 against its Armor 2, B takes nothing, intercede spent", () => {
    expectInterceded(end({ [PROMPT]: "use" }), 10);
  });
});

// ── dangerous terrain ─────────────────────────────────────────────────────────────────────

describe("Intercede on dangerous terrain (the source is the dangerous cell)", () => {
  // B steps from 0,1 onto a dangerous 0,0 and fails its ENGINEERING check (d20 = 1): 5 kinetic.
  const state = board([combatant("B", { pos: at(0, 1) }), pair()[1]!], (s) => {
    const painted = unwrap(applyEncounter(s, { type: "set_terrain", actorId: GM, cell: B_AT, terrain: customTerrainCell({ dangerous: true }) })).state;
    const active = activate("B")(painted);
    return { ...active, activation: { ...active.activation, round: 1 } };
  });
  const PROMPT = "C#terrain#0:C";
  const step = (choices?: Record<string, string>) =>
    refereeMove(state, { type: "request_move", combatantId: "B", to: B_AT, path: [at(0, 1), B_AT], ...(choices ? { choices } : {}) }, { actorId: GM, dice: scriptedDiceSource([1]), overlay: OVERLAY, checkpointConsumers: [] });

  test("unanswered: the offer reaches C", () => {
    expectOfferToC(step(), PROMPT);
  });

  test("Use: C takes the 5 against its Armor 2, B takes nothing, intercede spent", () => {
    expectInterceded(step({ [PROMPT]: "use" }), 3);
  });
});

// ── no source, no offer (ruling 5) ───────────────────────────────────────────────────────

describe("no positioned source, no offer: a burn tick", () => {
  test("B's 4 marked burn ticks at the end of its turn (ENGINEERING d20 = 1): B takes it, C is never asked", () => {
    const burning = { ...combatant("B", { pos: B_AT }), current: { hp: 20, heat: 0, burn: 4 } };
    const state = board([burning, pair()[1]!], activate("B"));
    const plan = refereeEndTurn(state, { type: "request_end_turn", combatantId: "B" }, { actorId: GM, dice: scriptedDiceSource([1]), overlay: OVERLAY });
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(hp(plan, "B")).toBe(16);
    expect(hp(plan, "C")).toBe(20);
    expect(spends(plan)).toEqual([]);
  });
});
