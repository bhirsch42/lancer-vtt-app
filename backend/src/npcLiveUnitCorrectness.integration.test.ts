/**
 * `npc-features-fielded-roster` Phase 12 — three live-unit defects on the landing-zone roster,
 * each driven through a real `EncounterRoom` with the real class spawned from its real pack:
 *
 *   1. **The Cataphract's Ram Cannon is ranged OR melee** (Core p.297: "[rules text omitted]
 * "). v3 freezes it as `[Range 5, Threat 2]`, which the
 *      range-shape test reads as ranged every time, so an adjacent swing paid Engaged's +1
 *      Difficulty and the target's cover. Now the attack is melee within Threat and ranged beyond
 *      (fork F2), `mode` overrides, melee beyond Threat is refused, and the other mode is refused
 *      for the rest of the turn.
 *   2. **The terraforming rig cannot make attacks** (`npcf_unarmed_plant`, `packs/session-one`),
 *      through the pack's own shipped sidecar entry (`cannotAttack`).
 *   3. **The Goliath is Size 3** — v3 stores `size: [[3],[3],[3]]`, which used to read as Size 1.
 *
 * The attack targets are hand-built `npc`-kind units on the pc side: a mech target would halt
 * every hit on the Brace offer (the tracker's Gotchas), and nothing here is about the target.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadPackFromZip, parsePack, type RawPack } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, latchedWeaponMode, squareCell, type Cell, type Combatant, type EncounterState, type ResolvedStep } from "@lancer-vtt/domain";
import {
  compileMoveCheckpointOffers,
  enumerateActions,
  loadSidecarChain,
  mergeOverlays,
  parseSidecar,
  scriptedDiceSource,
  SEED_OVERLAY,
  spawnNpc,
  type LoadedOverlay,
  type NpcClassBlock,
  type SidecarFiles,
} from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  last<T extends EncounterServerMessage["type"]>(type: T) {
    const hit = [...this.received].reverse().find((m) => m.type === type);
    return hit as Extract<EncounterServerMessage, { type: T }> | undefined;
  }
  count(type: EncounterServerMessage["type"]): number {
    return this.received.filter((m) => m.type === type).length;
  }
}

const REPO = join(import.meta.dir, "..", "..");
const V3_LCP = join(REPO, "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const SESSION_ONE = join(REPO, "packs", "session-one");

const v3 = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));

function sessionOnePack() {
  const read = (file: string): unknown => JSON.parse(readFileSync(join(SESSION_ONE, "content", file), "utf8"));
  const raw: RawPack = {
    manifest: read("lcp_manifest.json"),
    items: { npc_class: read("npc_classes.json"), npc_feature: read("npc_features.json") },
  };
  return parsePack(raw);
}

/** The session-one sidecar exactly as it ships, merged over the seed the way `WorldRooms.boot` merges it. */
function sessionOneOverlay(): LoadedOverlay {
  const dir = join(SESSION_ONE, "sidecar");
  const files: SidecarFiles = { "manifest.json": readFileSync(join(dir, "manifest.json"), "utf8") };
  for (const name of readdirSync(join(dir, "overlay")).filter((n) => n.endsWith(".json"))) {
    files[`overlay/${name}`] = readFileSync(join(dir, "overlay", name), "utf8");
  }
  const parsed = parseSidecar(files);
  expect(parsed.rejected).toEqual([]);
  return mergeOverlays(SEED_OVERLAY, loadSidecarChain([parsed]));
}

function spawnReal(args: { combatantId: string; classId: string; templateIds?: string[]; pos: Cell }): Combatant {
  const { combatantId, classId, templateIds, pos } = args;
  const compendium = new Compendium([v3, sessionOnePack()]);
  const npcClass = compendium.getById("npc_class", classId) as NpcClassBlock | undefined;
  if (!npcClass) throw new Error(`${classId} not found — fixture regression`);
  const r = spawnNpc({ combatantId, npcClass, tier: 1, compendium, ...(templateIds ? { templateIds } : {}) });
  if (!r.ok) throw new Error(`spawnNpc(${classId}) failed: ${r.error}`);
  return { ...r.value, pos };
}

const RAM_CANNON = "npcf_ram_cannon_cataphract";

/** The real tier-1 Cataphract, its Ram Cannon asserted to freeze the either-mode flag. */
function cataphract(args: { id: string; pos: Cell; templateIds?: string[]; skirmishes?: number }): { unit: Combatant; ramKey: string } {
  const unit = spawnReal({ combatantId: args.id, classId: "npcc_cataphract", pos: args.pos, ...(args.templateIds ? { templateIds: args.templateIds } : {}) });
  const ram = unit.base.weapons?.find((w) => w.id === RAM_CANNON);
  expect(ram?.eitherMode).toBe(true);
  expect(ram?.range).toEqual([
    { kind: "range", val: 5 },
    { kind: "threat", val: 2 },
  ]);
  expect(ram?.accuracy).toBe(1); // T1 innate +1 — the one accuracy die every attack below draws
  // A second Skirmish in one turn is the only way to swing twice at T1; the latch test widens the
  // allowance to get there (RAW's T2 "two attacks at a time" is not modeled).
  const withAllowance =
    args.skirmishes !== undefined ? { ...unit, base: { ...unit.base, actionAllowances: { ...(unit.base.actionAllowances ?? {}), skirmish: args.skirmishes } } } : unit;
  return { unit: withAllowance, ramKey: ram!.instanceId! };
}

/** A pc-side target: npc-kind so no Brace halt, Evasion 0 so the scripted d20 hits. */
function target(args: { id: string; pos: Cell; softCover?: boolean }): Combatant {
  return {
    id: args.id,
    kind: "npc",
    name: args.id,
    base: { allegiance: "pc", maxHp: 30, armor: 0, evasion: 0, edef: 8, speed: 4, size: 1, attackBonus: 0, saveTarget: 10 },
    current: { hp: 30, heat: 0 },
    statuses: args.softCover ? [{ name: "Soft Cover", source: "gm", expiry: { kind: "until_removed" } }] : [],
    pos: args.pos,
  };
}

function arena(args: { units: Combatant[]; actor: string; dice: number[]; overlay?: LoadedOverlay }) {
  const room = new EncounterRoom({
    encounterId: "phase12",
    initial: emptyEncounter("phase12", "phase12"),
    dice: scriptedDiceSource(args.dice),
    overlay: args.overlay ?? SEED_OVERLAY,
  });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  // Added off-board, then placed: `place_token` runs the post-move recompute that stamps Engaged.
  for (const c of args.units) {
    const { pos, ...unplaced } = c;
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: unplaced } });
    if (pos) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "place_token", actorId: gmId, combatantId: c.id, to: pos } });
  }
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "set_activation", actorId: gmId, activation: freshActivation("npc") } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: args.actor } });
  const intent = (i: EncounterIntent) => room.handle(gmId, { type: "encounter_intent", intent: i });
  return { room, gm, gmId, intent };
}

const toHitOf = (gm: FakeSocket) => (gm.last("encounter_change")!.resolution!.steps as ResolvedStep[]).find((s) => s.op === "to_hit") as { accuracy: number } | undefined;

function ramAttack(args: { attacker: string; target: string; ramKey: string; mode?: "melee" | "ranged" }): EncounterIntent {
  return { type: "request_attack", attacker: args.attacker, target: { kind: "unit", id: args.target }, weapon: args.ramKey, accuracy: 0, ...(args.mode ? { mode: args.mode } : {}) };
}

function latchOf(state: EncounterState, args: { id: string; ramKey: string }) {
  return latchedWeaponMode({ resources: state.combatants[args.id]!.current.resources, instanceKey: args.ramKey, turnOrdinal: state.activation.turnOrdinal });
}

describe("Phase 12.1 — the Ram Cannon is ranged or melee, per attack", () => {
  test("an adjacent swing is MELEE: no Engaged Difficulty, no cover — and the mode latches for the turn", () => {
    const { unit, ramKey } = cataphract({ id: "prince", pos: squareCell(0, 0) });
    const pc = target({ id: "pc-a", pos: squareCell(1, 0), softCover: true });
    // d20 15 hits; one d6 for the net +1 accuracy. A trailing 99 trips if anything else is drawn.
    const { room, gm, intent } = arena({ units: [unit, pc], actor: unit.id, dice: [15, 4, 99] });
    // Non-vacuity: the Prince really is Engaged, so a RANGED read would owe +1 Difficulty here.
    expect(room.state.combatants[unit.id]!.statuses.some((s) => s.name === "Engaged")).toBe(true);

    intent(ramAttack({ attacker: unit.id, target: pc.id, ramKey }));

    expect(gm.count("encounter_command_rejected")).toBe(0);
    // `to_hit.accuracy` is the kept d6, signed by the net count. Innate +1 alone ⇒ +4: Engaged
    // (ranged-only) and Soft Cover (ranged-only) both stayed out.
    expect(toHitOf(gm)?.accuracy).toBe(4);
    expect(room.state.combatants[pc.id]!.current.hp).toBe(25); // 5 kinetic, flat
    expect(latchOf(room.state, { id: unit.id, ramKey })).toBe("melee");
  });

  test("the SAME adjacent shot with --mode ranged pays Engaged AND soft cover — the discriminating control", () => {
    const { unit, ramKey } = cataphract({ id: "prince", pos: squareCell(0, 0) });
    const pc = target({ id: "pc-a", pos: squareCell(1, 0), softCover: true });
    const { room, gm, intent } = arena({ units: [unit, pc], actor: unit.id, dice: [15, 4, 99] });

    intent(ramAttack({ attacker: unit.id, target: pc.id, ramKey, mode: "ranged" }));

    expect(gm.count("encounter_command_rejected")).toBe(0);
    expect(toHitOf(gm)?.accuracy).toBe(-4); // net −1 (+1 innate, −1 Engaged, −1 soft cover) ⇒ the d6 as Difficulty
    expect(latchOf(room.state, { id: unit.id, ramKey })).toBe("ranged");
  });

  test("beyond Threat the default is RANGED (cover applies); --mode melee there is refused before any dice", () => {
    const { unit, ramKey } = cataphract({ id: "prince", pos: squareCell(0, 0) });
    const pc = target({ id: "pc-far", pos: squareCell(4, 0), softCover: true });
    const { room, gm, intent } = arena({ units: [unit, pc], actor: unit.id, dice: [15, 4, 99] });

    intent(ramAttack({ attacker: unit.id, target: pc.id, ramKey, mode: "melee" }));
    const refused = gm.last("encounter_command_rejected");
    expect(refused?.reason).toContain("reaches Threat 2");
    expect(room.state.combatants[pc.id]!.current.hp).toBe(30);

    intent(ramAttack({ attacker: unit.id, target: pc.id, ramKey }));
    expect(toHitOf(gm)?.accuracy).toBe(0); // net 0 (+1 innate, −1 soft cover; not Engaged 4 away) ⇒ no die
    expect(latchOf(room.state, { id: unit.id, ramKey })).toBe("ranged");
  });

  test("the other mode in the same turn is refused by name; the same mode again is not", () => {
    const { unit, ramKey } = cataphract({ id: "prince", pos: squareCell(0, 0), skirmishes: 2 });
    const near = target({ id: "pc-near", pos: squareCell(1, 0) });
    const far = target({ id: "pc-far", pos: squareCell(4, 0) });
    const { room, gm, intent } = arena({ units: [unit, near, far], actor: unit.id, dice: [15, 4, 15, 4, 99] });

    intent(ramAttack({ attacker: unit.id, target: near.id, ramKey })); // melee
    expect(gm.count("encounter_command_rejected")).toBe(0);

    intent(ramAttack({ attacker: unit.id, target: far.id, ramKey })); // would be ranged
    expect(gm.last("encounter_command_rejected")?.reason).toContain("not both in the same turn");
    expect(room.state.combatants[far.id]!.current.hp).toBe(30);

    intent(ramAttack({ attacker: unit.id, target: near.id, ramKey })); // melee again: fine
    expect(gm.count("encounter_command_rejected")).toBe(1);
    expect(room.state.combatants[near.id]!.current.hp).toBe(20);
  });

  test("an Elite's second turn is a new turn: the latch does not carry over", () => {
    const { unit, ramKey } = cataphract({ id: "prince", pos: squareCell(0, 0), templateIds: ["npct_elite"] });
    expect(unit.base.extraActivations).toBe(1);
    const near = target({ id: "pc-near", pos: squareCell(1, 0) });
    const far = target({ id: "pc-far", pos: squareCell(4, 0) });
    const { room, gm, gmId, intent } = arena({ units: [unit, near, far], actor: unit.id, dice: [15, 4, 15, 4, 99] });

    intent(ramAttack({ attacker: unit.id, target: near.id, ramKey })); // turn 1: melee
    expect(latchOf(room.state, { id: unit.id, ramKey })).toBe("melee");
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "end_turn", actorId: gmId, combatantId: unit.id } });
    // Hand the npc side the next activation without touching the global turn counter.
    room.handle(gmId, {
      type: "encounter_command",
      seq: 1,
      command: { type: "set_activation", actorId: gmId, activation: { ...room.state.activation, activeSide: "npc", turn: { phase: "idle" } } },
    });
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: unit.id } });
    expect(latchOf(room.state, { id: unit.id, ramKey })).toBeUndefined();

    intent(ramAttack({ attacker: unit.id, target: far.id, ramKey })); // turn 2: ranged
    expect(gm.count("encounter_command_rejected")).toBe(0);
    expect(room.state.combatants[far.id]!.current.hp).toBe(25);
  });

  test("--mode on a weapon with one mode is refused, not silently ignored", () => {
    // The Assault's Heavy Assault Rifle (a Main Rifle): the Sniper's AMR used to stand in here,
    // but a Superheavy is refused as a Skirmish before the mode gate is reached.
    const assault = spawnReal({ combatantId: "assault", classId: "npcc_assault", pos: squareCell(0, 0) });
    const pc = target({ id: "pc-a", pos: squareCell(5, 0) });
    const rifleKey = assault.base.weapons!.find((w) => w.id === "npcf_heavy_assault_rifle_assault")!.instanceId!;
    const { gm, intent } = arena({ units: [assault, pc], actor: assault.id, dice: [99] });
    intent({ type: "request_attack", attacker: assault.id, target: { kind: "unit", id: pc.id }, weapon: rifleKey, accuracy: 0, mode: "melee" });
    expect(gm.last("encounter_command_rejected")?.reason).toContain("is not a ranged-or-melee weapon");
  });
});

describe("Phase 12.2 — the terraforming rig cannot make attacks", () => {
  const overlay = sessionOneOverlay();

  test("Ram, Grapple, Improvised Attack, Invade and Overwatch are refused by name; Boost is not", () => {
    const rig = spawnReal({ combatantId: "rig-a", classId: "npcc_terraforming_rig", pos: squareCell(0, 0) });
    expect(rig.base.npcFeatureEffectIds).toContain("npcf_unarmed_plant");
    expect(rig.base.weapons ?? []).toEqual([]);
    const hostile: Combatant = { ...target({ id: "hostile", pos: squareCell(4, 0) }), base: { ...target({ id: "hostile", pos: squareCell(4, 0) }).base, allegiance: "npc" } };
    const { room, gm, gmId, intent } = arena({ units: [rig, hostile], actor: rig.id, dice: [99], overlay });

    const tries: EncounterIntent[] = [
      { type: "request_attack", attacker: rig.id, target: { kind: "unit", id: hostile.id }, weapon: "act_ram", accuracy: 0 },
      { type: "request_attack", attacker: rig.id, target: { kind: "unit", id: hostile.id }, weapon: "act_grapple", accuracy: 0 },
      { type: "request_attack", attacker: rig.id, target: { kind: "unit", id: hostile.id }, weapon: "act_improvised_attack", accuracy: 0 },
      { type: "request_attack", attacker: rig.id, target: { kind: "unit", id: hostile.id }, weapon: "act_invade", accuracy: 0, tech: true },
      { type: "request_attack", attacker: rig.id, target: { kind: "unit", id: hostile.id }, accuracy: 0, reaction: true },
    ];
    for (const t of tries) {
      const before = gm.count("encounter_command_rejected");
      intent(t);
      expect(gm.count("encounter_command_rejected")).toBe(before + 1);
      const r = gm.last("encounter_command_rejected")!;
      expect(r.reason).toContain("cannot make attacks (npcf_unarmed_plant)");
      expect(r.category).toBe("illegal");
    }
    expect(room.state.combatants[hostile.id]!.current.hp).toBe(30);

    // Non-attack verbs stay open: the rig still Boosts.
    room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "boost", actorId: gmId, combatantId: rig.id } });
    expect(room.state.activation.turn.phase === "acting" && room.state.activation.turn.budget.actions).toBeLessThan(2);
  });

  test("a hostile starting a move beside the rig raises no Overwatch offer from it (the take would be refused)", () => {
    const rig = spawnReal({ combatantId: "rig-a", classId: "npcc_terraforming_rig", pos: squareCell(0, 0) });
    const mover = target({ id: "pc-a", pos: squareCell(4, 0) }); // the rig is Size 4: (4,0) is the first cell beside it.
    // The rig holds the turn only so the encounter is in its acting phase (the gather is empty otherwise).
    const { room } = arena({ units: [rig, mover], actor: rig.id, dice: [99], overlay });
    const offersWith = (o: LoadedOverlay) =>
      compileMoveCheckpointOffers({
        state: room.state,
        declaredMove: { moverId: mover.id, from: squareCell(4, 0), to: squareCell(6, 0) },
        choices: undefined,
        interactive: true,
        dice: scriptedDiceSource([]),
        overlay: o,
      }).filter((offer) => offer.watcherId === rig.id);
    // Control: without the session-one sidecar the weaponless rig threatens 1 (unarmed strike) and is offered the shot.
    expect(offersWith(SEED_OVERLAY)).toHaveLength(1);
    expect(offersWith(overlay)).toEqual([]);
  });

  test("the rig's action rows carry no attack verbs; a Cataphract's still do", () => {
    const rig = spawnReal({ combatantId: "rig-a", classId: "npcc_terraforming_rig", pos: squareCell(0, 0) });
    const { unit } = cataphract({ id: "prince", pos: squareCell(8, 8) });
    const compendium = new Compendium([v3, sessionOnePack()]);
    const { room } = arena({ units: [rig, unit], actor: rig.id, dice: [99], overlay });
    const rows = (c: Combatant) => enumerateActions({ combatant: c, compendium, overlay, state: room.state }).map((d) => ({ id: d.id, route: d.route }));
    const rigRows = rows(room.state.combatants[rig.id]!);
    expect(rigRows.filter((d) => d.route === "attack")).toEqual([]);
    expect(rigRows.map((d) => d.id)).toContain("boost");
    expect(rows(room.state.combatants[unit.id]!).some((d) => d.id === "ram")).toBe(true);
  });
});

describe("Phase 12.3 — nested per-tier size choices", () => {
  test("the Goliath spawns at Size 3 (v3 `size: [[3],[3],[3]]`)", () => {
    const goliath = spawnReal({ combatantId: "goliath", classId: "npcc_goliath", pos: squareCell(0, 0) });
    expect(goliath.base.size).toBe(3);
  });

  test("a choice list takes its first entry, as COMP/CON does (Assassin [[0.5,1],…] → 1/2)", () => {
    const assassin = spawnReal({ combatantId: "assassin", classId: "npcc_assassin", pos: squareCell(0, 0) });
    expect(assassin.base.size).toBe(0.5);
  });
});
