/**
 * The `npc-features-fielded-roster` Phase 8.1 part 2 demo — a REAL Sniper spawned from the
 * purchased v3 fixture, firing its REAL Anti-Materiel Rifle at a marked target, driven through a
 * real `EncounterRoom`. RAW (Core p.309, the Sniper's [rules text omitted]
 * ."*
 *
 * **What is test-local and what is real.** The Sniper, its AMR profile (flat 10 kinetic, AP,
 * innate `accuracy: 2`, confirmed against the actual fixture bytes) and the whole room/attack path
 * are real. The two overlay entries are test-local, keyed on the ids the Phase 8.2 pack entry will
 * ship under — `npcf_snipers_mark_sniper` (the Full action that plants the mark; unused by this
 * file, present so the id is named where it belongs) and the `"Sniper's Mark"` STATUS entry, which
 * is where the `substituteStructureDamage` facet really lives: the facet is TARGET-side, so it has
 * to be gathered off the marked combatant, never off the Sniper.
 *
 * The three pins:
 *
 *   1. **The substitution itself** — a hit on the marked target emits `structure_delta -1` and the
 *      Structure Damage table's own `table_check` witness, and NO `hp_delta`/`damage` step at all.
 *      The target's HP is untouched in committed room state.
 *   2. **The discriminating negative** — the same Sniper, the same AMR, an UNMARKED target: full
 *      HP damage, no structure point. Without this the first test would pass just as well if the
 *      engine had started dealing structure damage to everyone.
 *   3. **The interception window is really reached** (the CPJ-style pin) — a marked target that
 *      also carries Custom Paint Job halts the resolution on the structure-loss interception
 *      prompt before any table roll, and a recorded `use` + a 6 un-takes the point. It also pins
 *      that a successful interception never *reduces* HP here: RAW's "you return to 1 HP" is a
 *      restore from the 0 an HP-driven cascade reached, and this cascade never touched HP.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { applyEncounter, emptyEncounter, freshActivation, grantedAffordance, squareCell, type Combatant, type ResolvedStep } from "@lancer-vtt/domain";
import { scriptedDiceSource, SEED_OVERLAY, spawnNpc, structureInterceptPromptId, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage, type RequestBarrage, unwrap } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

/** A fake socket that records every decoded message it's sent (mirrors npcFeatureHunkerDownReaction.integration.test.ts). */
class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
}

const FIXTURES = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures");
const V3_LCP = join(FIXTURES, "lancer-npc-data-v3.lcp");

/** The Sniper's own feature ids, confirmed against the fixture bytes (both `base: true`). */
const SNIPERS_MARK_FEATURE = "npcf_snipers_mark_sniper";
const AMR = "npcf_anti_materiel_rifle_sniper";
/**
 * The AMR's own frozen INSTANCE key — what the attack intent names, never the compendium id
 * (`checkAttackWeapon` matches on `weaponInstanceKey`, and an NPC's flat freeze mints
 * `npc:${index}`). Asserted against the real spawned profile in {@link buildSniper}.
 */
const AMR_KEY = "npc:0";
/** The status the Full action plants — the entry that carries the target-side facet. */
const MARK_STATUS = "Sniper's Mark";

const PAINT_JOB = "ms_custom_paint_job";
const PAINT_JOB_ACTION = `${PAINT_JOB}:0`;

/**
 * The test-local overlay. `MARK_STATUS`'s `modifier` is the Phase 8.1 part 2 subject; its
 * `match: { family: "attack", cover: "none" }` is Phase 8.1 part 1's own cover event fact, kept
 * here so the two halves are exercised composed rather than each alone (RAW: a marked character
 * "ignore[s] it and take[s] damage normally if they are in cover or PRONE"). The feature entry is
 * a bare, effect-less placeholder — Phase 8.2 authors the real action clause under `packs/`.
 */
const MARK_ENTRY: OverlayEntry = {
  id: MARK_STATUS,
  effects: [{ kind: "modifier", match: { family: "attack", cover: "none" }, mod: { substituteStructureDamage: true } }],
};
const SNIPERS_MARK_ENTRY: OverlayEntry = { id: SNIPERS_MARK_FEATURE, effects: [] };
const OVERLAY = { ...SEED_OVERLAY, [MARK_ENTRY.id]: MARK_ENTRY, [SNIPERS_MARK_ENTRY.id]: SNIPERS_MARK_ENTRY };

/** Spawn the REAL Sniper class off the purchased v3 fixture at tier 1. */
function spawnRealSniper(combatantId: string): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const compendium = new Compendium([pack]);
  const sniperClass = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_sniper");
  if (!sniperClass) throw new Error("npcc_sniper not found in the v3 fixture — fixture regression");
  const r = spawnNpc({ combatantId, npcClass: sniperClass, tier: 1, compendium });
  if (!r.ok) throw new Error(`spawnNpc failed for npcc_sniper: ${r.error}`);
  return r.value;
}

/** The Sniper, placed, with its real AMR asserted present (non-vacuity for every test below). */
function buildSniper(combatantId: string): Combatant {
  const raw = spawnRealSniper(combatantId);
  const amr = raw.base.weapons?.find((w) => w.id === AMR);
  expect(amr).toBeDefined(); // the real AMR really ships as a frozen weapon profile
  expect(amr!.damage.bonus).toBe(10); // tier 1's flat 10 kinetic — no damage dice at all
  expect(amr!.instanceId).toBe(AMR_KEY); // the key the attack intent names
  expect(raw.base.equippedSystems?.some((s) => s.id === SNIPERS_MARK_FEATURE)).toBe(true); // the System-typed feature rides equippedSystems
  const state = unwrap(applyEncounter(emptyEncounter("enc", "Arena"), { type: "add_combatant", actorId: "gm", combatant: raw }));
  expect(state.state.combatants[combatantId]!.base.weapons?.some((w) => w.id === AMR)).toBe(true);
  return { ...raw, pos: squareCell(0, 0) };
}

/** Args for {@link markedMech} (`CODE_STYLE.md` max-params-3). */
type MarkedMechArgs = {
  id: string;
  /** Carry the `"Sniper's Mark"` status? `false` is the discriminating-negative fixture. */
  marked: boolean;
  /** Equip Custom Paint Job (with its frozen scene cap) — the interception-window fixture. */
  paintJob?: boolean;
};

/**
 * The target: an ordinary 4-structure mech at full HP, `evasion: 0` so the scripted d20 always
 * hits. Deliberately at FULL HP — the substitution's whole point is that it takes a structure
 * point without the HP track ever reaching 0.
 */
function markedMech(args: MarkedMechArgs): Combatant {
  const { id, marked, paintJob = false } = args;
  return {
    id,
    kind: "mech",
    name: id,
    base: {
      allegiance: "pc", maxHp: 20, maxHeat: 6, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 11,
      maxStructure: 4, maxStress: 4,
      ...(paintJob
        ? {
            equippedSystems: [{ id: PAINT_JOB, instanceId: "system:0", name: "Custom Paint Job", tags: [{ id: "tg_unique" }, { id: "tg_indestructible" }] }],
            affordances: [grantedAffordance(PAINT_JOB, 0, { limited: { max: 1 } })],
          }
        : {}),
    },
    current: { hp: 20, heat: 0, structure: 4, stress: 4 },
    statuses: marked ? [{ name: MARK_STATUS, source: "sniper", expiry: { kind: "until_removed" } }] : [],
    pos: squareCell(3, 0),
  };
}

/** Args for {@link arena} (`CODE_STYLE.md` max-params-3). */
type ArenaArgs = { encounterId: string; dice: number[]; target: Combatant; sniper: Combatant };

/**
 * A room holding the Sniper (npc side) and the target (pc side), with the Sniper actually
 * ACTIVATED — a fresh `EncounterState`'s `activation.activeSide` is `"pc"`, so an `activate_unit`
 * on an npc-side combatant is rejected until a `set_activation` carrying `freshActivation("npc")`
 * flips the side (the project's own gotcha; mirrors the CLI's `set-activation --side npc`).
 */
function arena(args: ArenaArgs) {
  const { encounterId, dice, target, sniper } = args;
  const room = new EncounterRoom({
    encounterId,
    initial: emptyEncounter(encounterId, encounterId),
    dice: scriptedDiceSource(dice),
    overlay: OVERLAY,
  });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of [sniper, target]) {
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  }
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: sniper.id } });
  return { room, gm, gmId };
}

/**
 * The AMR attack intent — the Sniper's real frozen weapon id. A Barrage, not a Skirmish: the AMR
 * is a Superheavy Rifle, which fires only as part of a Barrage (Core p.70), committing its own
 * mount alone.
 */
const amrAttack = (sniperId: string, targetId: string): RequestBarrage => ({
  type: "request_barrage",
  attacker: sniperId,
  target: { kind: "unit", id: targetId },
  weapon: AMR_KEY,
  mounts: ["mount:0"],
  accuracy: 0,
});

const stepsOf = (gm: FakeSocket): ResolvedStep[] => gm.last("encounter_change")!.resolution!.steps as ResolvedStep[];

describe("Phase 8.1 part 2 — Sniper's Mark: a marked hit deals 1 structure damage instead of its damage", () => {
  test("a REAL AMR hit on a MARKED target emits structure_delta -1 and the structure check, and never touches HP", () => {
    const sniper = buildSniper("sniper-sub");
    const target = markedMech({ id: "marked-a", marked: true });
    // d20=10 (hit vs evasion 0), then the AMR's innate `accuracy: 2` pool (two d6: 3, 5 — the
    // highest is kept), then the Structure Damage table's own d6: 5 -> "Glancing Blow" (a 4 would
    // land System Trauma, which needs a loadout to destroy). NO damage die is scripted because
    // none is drawn: the substitution runs ahead of the up-front damage draw, and the AMR's damage
    // is flat anyway. The trailing 99 is the re-draw tripwire — if it ever surfaces, something
    // drew a die this path is not supposed to draw.
    const { room, gm, gmId } = arena({ encounterId: "sniper-sub", dice: [10, 3, 5, 5, 99], target, sniper });

    room.handle(gmId, { type: "encounter_intent", intent: amrAttack(sniper.id, target.id) });

    const steps = stepsOf(gm);
    const structure = steps.find((s) => s.op === "structure_delta") as { delta: number } | undefined;
    expect(structure?.delta).toBe(-1);
    expect(steps.some((s) => s.op === "damage")).toBe(false); // no damage was rolled or dealt at all
    expect(steps.some((s) => s.op === "hp_delta")).toBe(false); // and none landed on the HP track
    expect(steps.some((s) => s.op === "table_check")).toBe(true); // the Structure Damage check really ran
    // No prompt at all: the substitution skips the DAMAGE-interception window (Brace's RAW trigger
    // is "…and damage has been rolled", and nothing was). The unmarked control below halts on
    // exactly that window, which is what makes this absence a measurement rather than an accident.
    expect(gm.last("encounter_prompt")).toBeUndefined();

    const after = room.state.combatants[target.id]!;
    expect(after.current.hp).toBe(20); // untouched
    expect(after.current.structure).toBe(3); // 4 -> 3, the one substituted point
  });

  test("the SAME Sniper, the SAME AMR, an UNMARKED target: ordinary HP damage, no structure point", () => {
    const sniper = buildSniper("sniper-plain");
    const target = markedMech({ id: "unmarked-a", marked: false });
    // d20=10, the accuracy pool (3, 5), and nothing else: the AMR's damage is a flat 10 with no
    // dice. The 99 tripwire stays unread.
    const { room, gm, gmId } = arena({ encounterId: "sniper-plain", dice: [10, 3, 5, 99], target, sniper });

    room.handle(gmId, { type: "encounter_intent", intent: amrAttack(sniper.id, target.id) });

    // The ordinary path DOES open the damage-interception window — the mech target is offered
    // Brace. Declined here so the comparison is against undiminished damage; its mere presence is
    // the counterpart to the substituted hit's own "no prompt at all" assertion above.
    const brace = gm.last("encounter_prompt");
    expect(brace).toBeDefined();
    expect(brace!.prompt.promptId).toBe(`brace:${target.id}`);
    // Hoisted rather than inlined: `prompt.intent` is the whole `EncounterIntent` union, and an
    // inline object literal gets excess-property-checked against every arm of it (several of which
    // carry no `choices`). Same shape the sibling reaction round-trip tests use.
    const declined = { ...brace!.prompt.intent, choices: { [`brace:${target.id}`]: "decline" } };
    room.handle(gmId, { type: "encounter_intent", intent: declined });

    const steps = stepsOf(gm);
    expect(steps.some((s) => s.op === "structure_delta")).toBe(false);
    const damage = steps.find((s) => s.op === "damage") as { final: number } | undefined;
    expect(damage?.final).toBe(10); // the AMR's flat tier-1 damage, unmitigated (armor 0)
    expect(room.state.combatants[target.id]!.current.hp).toBe(10);
    expect(room.state.combatants[target.id]!.current.structure).toBe(4); // untouched
  });

  test("a marked target with Custom Paint Job still gets its structure-loss interception prompt — and a successful one never costs it HP", () => {
    const sniper = buildSniper("sniper-cpj");
    const target = markedMech({ id: "marked-cpj", marked: true, paintJob: true });
    // Leg 1 draws d20=10 + the accuracy pool (3, 5) and then HALTS on the interception — its own
    // d6 is drawn only after the answer is recorded (`structureIntercept.ts`'s load-bearing rule).
    // Leg 2 replays those three and then draws the interception's 6, which ignores the damage, so
    // the Structure Damage pool is never rolled: a 99 in either recorded prefix would mean a die
    // was drawn out of order.
    const { room, gm, gmId } = arena({ encounterId: "sniper-cpj", dice: [10, 3, 5, 6, 99, 99], target, sniper });

    room.handle(gmId, { type: "encounter_intent", intent: amrAttack(sniper.id, target.id) });

    const prompt = gm.last("encounter_prompt");
    expect(prompt).toBeDefined();
    // The structure point is marked and the window opens BEFORE the table is rolled — the whole
    // reason the substitution goes through `resolveDamageCascade` instead of emitting its own step.
    expect(prompt!.prompt.promptId).toBe(structureInterceptPromptId("custom_paint_job", target.id, 3));
    expect(prompt!.prompt.who).toBe(target.id);
    expect((prompt!.prompt.intent as { recordedDice?: number[] }).recordedDice).toEqual([10, 3, 5]);
    expect(room.state.combatants[target.id]!.current.structure).toBe(4); // nothing committed yet

    const answered = { ...prompt!.prompt.intent, choices: { [structureInterceptPromptId("custom_paint_job", target.id, 3)]: "use" } };
    room.handle(gmId, { type: "encounter_intent", intent: answered });

    const steps = stepsOf(gm);
    const deltas = steps.filter((s) => s.op === "structure_delta") as { delta: number }[];
    expect(deltas.map((d) => d.delta)).toEqual([-1, 1]); // taken, then given back by the interception
    expect(steps.some((s) => s.op === "table_check")).toBe(false); // the table never rolled
    // The floor that matters here: RAW's "you return to 1 HP" is a RESTORE from the 0 an HP-driven
    // cascade reached. This cascade never touched HP, so a successful interception must emit no
    // `hp_delta` at all — an unfloored `1 - 20` would have been the worst hit of the fight.
    expect(steps.some((s) => s.op === "hp_delta")).toBe(false);
    const after = room.state.combatants[target.id]!;
    expect(after.current.hp).toBe(20);
    expect(after.current.structure).toBe(4); // un-taken
    expect(after.current.affordanceState?.[PAINT_JOB_ACTION]?.uses).toBe(1); // the charge burned
  });
});
