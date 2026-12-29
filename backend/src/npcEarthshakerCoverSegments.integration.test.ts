/**
 * `npc-features-fielded-roster` Phase 18 (engine) — Earthshaker Shells' two hard-cover segments,
 * placed by the GM during the loaded Bombard Cannon attack (demand `attack_directed_deploy_sites`).
 *
 * RAW (v3 `npcf_earthshaker_shells_bombard`, Core p.294): "[rules text omitted]
 *
 *
 * )."
 *
 * A REAL tier-1 Bombard off the purchased v3 fixture fires its REAL Bombard Cannon (Range 25,
 * Blast 2) through a real `EncounterRoom`, after its own Free action loads the shell. The overlay
 * entry is a TEST-LOCAL copy of the shipped `npcf_earthshaker_shells_bombard` with the advisory
 * swapped for the area-scoped `deploy_object` the Phase 18 tick authors; the shipped entry is not
 * touched here.
 *
 * Square grid (Chebyshev), 17×17. The Bombard stands at (0,8), the aimed Everest `tgt` at (10,8),
 * so Burst 3 of the targeted space is x 7..13, y 5..11. `shooter` at (15,8) is outside it.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Compendium, loadCoreCompendium, loadPackFromZip } from "@lancer-vtt/compendium";
import { emptyEncounter, freshActivation, squareCell, weaponInstanceKey, type Combatant, type PilotData, type ToHitStep } from "@lancer-vtt/domain";
import { deployObjectSitePromptId, mountKeyOf, scriptedDiceSource, SEED_OVERLAY, spawnMech, spawnNpc, type NpcClassBlock, type OverlayEntry } from "@lancer-vtt/rules";
import { decode, unwrap, type EncounterIntent, type EncounterServerMessage, type RequestBarrage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
  prompts() {
    return this.received.filter((m): m is Extract<EncounterServerMessage, { type: "encounter_prompt" }> => m.type === "encounter_prompt");
  }
  lastPrompt() {
    return this.prompts().at(-1);
  }
  resolution() {
    const hit = [...this.received].reverse().find((m) => m.type === "encounter_change" && m.resolution !== undefined) as
      | Extract<EncounterServerMessage, { type: "encounter_change" }>
      | undefined;
    return hit?.resolution;
  }
}

const V3_LCP = join(import.meta.dir, "..", "..", "packages", "compendium", "test", "fixtures", "lancer-npc-data-v3.lcp");
const ENTITY_ID = "npcf_earthshaker_shells_bombard";
const LOAD = `${ENTITY_ID}:0`;
const MARKER = "Earthshaker Loaded";
const CANNON = "npcf_bombard_cannon_bombard";
const GROUP = "earthshaker_debris";
const PICK_0 = deployObjectSitePromptId(GROUP, 0);
const PICK_1 = deployObjectSitePromptId(GROUP, 1);
/**
 * Hard cover that does NOT block line of sight. Jericho's profile (`blocksSight: true`) was tried
 * first: measured, a Size-1 `blocksSight` object adjacent to the target blocks the shot outright
 * ("no line of sight") instead of granting hard cover, while RAW's debris is hard cover.
 */
const HARD_COVER = { blocksMovement: true, cover: "hard" } as const;

/** The shipped entry with the advisory replaced by the Phase 18 deploy — the clause the tick authors. */
const EARTHSHAKER: OverlayEntry = {
  id: ENTITY_ID,
  effects: [
    {
      kind: "action",
      activation: "free",
      effect: [{ op: "add_status", status: MARKER, target: "self", until: { kind: "turn", edge: "end", who: "source" } }],
    },
    {
      kind: "triggered",
      on: "attack",
      match: { family: "attack", phase: "declared", actionId: CANNON },
      condition: { op: "has_status", status: MARKER, who: "self" },
      effect: [
        {
          op: "for_each",
          in: { shape: "disk", size: 3, origin: "site", select: "character" },
          as: "target",
          effect: [
            {
              op: "force_save",
              stat: "hull",
              cause: "prone",
              actor: "target",
              on_fail: [{ op: "add_status", status: "Prone", target: "target", until: { kind: "until_removed" } }],
            },
          ],
        },
        {
          op: "deploy_object",
          name: "Debris",
          sectionCount: 2,
          kind: "object",
          armor: 0,
          objectProfile: HARD_COVER,
          groupId: GROUP,
          within: { shape: "disk", size: 3, origin: "site" },
          repeatable: true,
        },
        { op: "remove_status", status: MARKER, target: "self" },
      ],
    },
  ],
};
const OVERLAY = { ...SEED_OVERLAY, [ENTITY_ID]: EARTHSHAKER };

function realBombard(): Combatant {
  const pack = loadPackFromZip(new Uint8Array(readFileSync(V3_LCP)));
  const cls = (pack.items.npc_class as NpcClassBlock[]).find((c) => c.id === "npcc_bombard");
  if (!cls) throw new Error("npcc_bombard not in the v3 fixture");
  const r = spawnNpc({ combatantId: "boss", npcClass: cls, tier: 1, compendium: new Compendium([pack]) });
  if (!r.ok) throw new Error(r.error);
  expect(r.value.base.equippedSystems?.map((s) => s.id)).toContain(ENTITY_ID);
  return { ...r.value, name: "Bombard", pos: squareCell(0, 8) };
}

function cannonKey(bombard: Combatant): string {
  const w = (bombard.base.weapons ?? []).find((x) => x.id === CANNON);
  if (!w) throw new Error("no Bombard Cannon on the spawn");
  return weaponInstanceKey(w);
}

const PILOT: PilotData = {
  id: "p1", callsign: "Anvil", name: "R. Kade", level: 2,
  mechSkills: { hull: 2, agi: 1, sys: 1, eng: 2 },
  skills: {}, talents: {}, licenses: [], coreBonuses: [], gear: [], printedMechs: {},
  mechs: [{
    id: "m1", name: "Everest", frameId: "mf_standard_pattern_i_everest", activeLoadoutIndex: 0,
    loadouts: [{ id: "l1", name: "Default", mounts: [{ type: "Main", slots: [{ weaponId: "mw_assault_rifle" }] }] }],
  }],
  owner: "gm",
};

function realEverest(id: string, at: { x: number; y: number }): Combatant {
  const mech = unwrap(spawnMech({ combatantId: id, pilotData: PILOT, mechIdx: 0, compendium: loadCoreCompendium() }));
  return { ...mech, name: id, pos: squareCell(at.x, at.y) };
}

const debrisIds = (room: EncounterRoom) => Object.keys(room.state.combatants).filter((id) => id.startsWith(`boss:${GROUP}:`)).sort();

/**
 * One loaded cannon shot's draws: `tgt`'s Hull save d20 (10 + 2 vs DC 11: passes, so no Prone), the
 * cannon's to-hit d20, and the d6 of its Inaccurate difficulty (10 + 2 − 6 = 6 vs Evasion 9: a
 * miss, so no damage dice). A re-submitted answer replays the recorded draws rather than rolling
 * again, so a halted-then-answered shot still takes just these three.
 */
const SHOT = [10, 10, 6] as const;

/** A room with the Bombard's shell loaded, its turn active, and the loaded cannon shot not yet fired. */
function setup(dice: readonly number[]) {
  const bombard = realBombard();
  const room = new EncounterRoom({ encounterId: "es", initial: emptyEncounter("es", "es", "2d-square"), dice: scriptedDiceSource(dice), overlay: OVERLAY });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  for (const c of [bombard, realEverest("tgt", { x: 10, y: 8 }), realEverest("shooter", { x: 15, y: 8 })]) cmd({ type: "add_combatant", combatant: c });
  cmd({ type: "set_activation", activation: freshActivation("npc") });
  cmd({ type: "activate_unit", combatantId: "boss" });
  const send = (intent: EncounterIntent) => room.handle(gmId, { type: "encounter_intent", intent });
  send({ type: "request_activate", actor: "boss", action: LOAD });
  expect(room.state.combatants["boss"]!.statuses.map((s) => s.name)).toContain(MARKER);
  // A Barrage: the Bombard Cannon is a Superheavy Cannon, which fires only as part of a Barrage
  // (Core p.70), committing its own mount alone.
  const weapon = cannonKey(bombard);
  const shot: RequestBarrage = { type: "request_barrage", attacker: "boss", target: { kind: "unit", id: "tgt" }, weapon, mounts: [mountKeyOf(bombard.base.mounts, weapon)], accuracy: 0 };
  /** Re-submit the last prompt's echoed intent with one more recorded choice. */
  const answer = (promptId: string, cell: string) => {
    const echoed = gm.lastPrompt()!.prompt.intent as RequestBarrage;
    send({ ...echoed, choices: { ...(echoed.choices ?? {}), [promptId]: cell } });
  };
  return { room, gm, gmId, send, cmd, shot, answer };
}

describe("Earthshaker Shells — the GM places two Size-1 hard-cover segments inside Burst 3 of the targeted space", () => {
  test("--site answers: both segments spawn at the answered cells as real hard-cover objects, and the marker is consumed", () => {
    const { room, gm, send, shot } = setup(SHOT);
    send({ ...shot, sites: [squareCell(11, 8), squareCell(12, 8)] });
    const steps = gm.resolution()!.steps as { op: string }[];
    expect(steps.filter((s) => s.op === "spawn_object")).toHaveLength(2);
    expect(debrisIds(room)).toEqual([`boss:${GROUP}:0:0`, `boss:${GROUP}:0:1`]);
    const [a, b] = debrisIds(room).map((id) => room.state.combatants[id]!);
    expect(a!.pos).toEqual(squareCell(11, 8));
    expect(b!.pos).toEqual(squareCell(12, 8));
    for (const seg of [a!, b!]) {
      expect(seg.kind).toBe("object");
      expect(seg.base.size).toBe(1);
      expect(seg.base.objectProfile).toEqual(HARD_COVER);
    }
    expect(room.state.combatants["boss"]!.statuses.map((s) => s.name)).not.toContain(MARKER);
  });

  test("no answer: the attack stops on a per-section prompt listing the free cells in the area; the answers place the segments", () => {
    const { room, gm, send, shot, answer } = setup(SHOT);
    send(shot);
    const first = gm.lastPrompt()!.prompt;
    expect(first.promptId).toBe(PICK_0);
    expect(first.who).toBe("boss");
    expect(first.answerKind).toBe("cell");
    expect(first.section).toEqual({ index: 0, count: 2, size: 1, placed: [] });
    expect(first.options.find((o) => o.id === "7,5")?.cell).toEqual(squareCell(7, 5));
    const ids = first.options.map((o) => o.id);
    expect(ids).toHaveLength(48); // 7×7 minus the target's own occupied cell
    expect(ids).not.toContain("10,8");
    expect(ids).not.toContain("14,8");
    expect(debrisIds(room)).toEqual([]); // nothing lands until every section is placed

    answer(PICK_0, "7,5");
    const second = gm.lastPrompt()!.prompt;
    expect(second.promptId).toBe(PICK_1);
    expect(second.answerKind).toBe("cell");
    expect(second.section).toEqual({ index: 1, count: 2, size: 1, placed: [squareCell(7, 5)] });
    expect(second.options.map((o) => o.id)).not.toContain("7,5");
    answer(PICK_1, "13,11");
    expect(debrisIds(room).map((id) => room.state.combatants[id]!.pos)).toEqual([squareCell(7, 5), squareCell(13, 11)]);
  });

  test("a site outside the area is rejected: the attack stops on the prompt naming it, and nothing lands", () => {
    const { room, gm, send, shot } = setup([10]); // the Hull save d20; the bad site stops it before the to-hit
    const before = room.state;
    send({ ...shot, sites: [squareCell(11, 8), squareCell(14, 8)] });
    const p = gm.lastPrompt()!.prompt;
    expect(p.promptId).toBe(PICK_1);
    expect(p.prompt).toContain("14,8 is not a free space within Burst 3 of 10,8");
    expect(p.options.map((o) => o.id)).not.toContain("14,8");
    expect(room.state).toBe(before);
    expect(debrisIds(room)).toEqual([]);
    expect(room.state.combatants["boss"]!.statuses.map((s) => s.name)).toContain(MARKER);
  });

  test("an occupied cell inside the area is rejected the same way", () => {
    const { room, gm, send, shot } = setup([10]); // the Hull save d20; the bad site stops it before the to-hit
    send({ ...shot, sites: [squareCell(10, 8), squareCell(11, 8)] });
    expect(gm.lastPrompt()!.prompt.promptId).toBe(PICK_0);
    expect(gm.lastPrompt()!.prompt.prompt).toContain("10,8 is not a free space");
    expect(debrisIds(room)).toEqual([]);
  });

  test("the segments give hard cover to a later attack through them; without them the same shot has none", () => {
    const shootTgt = (withDebris: boolean) => {
      // The shooter's Assault Rifle to-hit d20 (10 + Grit 1 vs Evasion 8). Through the debris: hard
      // cover's two difficulty d6 (keep 6: 10 + 1 − 6 = 5, a miss). In the open: a hit, and its 1d6
      // damage.
      const { room, gm, send, shot, cmd } = setup(withDebris ? [...SHOT, 10, 6, 6] : [10, 3]);
      if (withDebris) send({ ...shot, sites: [squareCell(11, 8), squareCell(11, 7)] });
      cmd({ type: "set_activation", activation: freshActivation("pc") });
      cmd({ type: "activate_unit", combatantId: "shooter" });
      send({ type: "request_attack", attacker: "shooter", target: { kind: "unit", id: "tgt" }, accuracy: 0, choices: { "brace:tgt": "decline" } });
      const toHit = (gm.resolution()!.steps as ToHitStep[]).find((s) => s.op === "to_hit" && s.attacker === "shooter");
      expect(toHit).toBeDefined();
      return toHit!;
    };
    expect(shootTgt(true).cover).toBe("hard");
    expect(shootTgt(false).cover).toBeUndefined();
  });

  test("undo removes both segments and restores the loaded marker", () => {
    const { room, gmId, send, shot } = setup(SHOT);
    send({ ...shot, sites: [squareCell(11, 8), squareCell(12, 8)] });
    expect(debrisIds(room)).toHaveLength(2);
    room.handle(gmId, { type: "encounter_undo" });
    expect(debrisIds(room)).toEqual([]);
    expect(room.state.combatants["boss"]!.statuses.map((s) => s.name)).toContain(MARKER);
  });

  test("a second shell mints a fresh group rather than no-opping on the first shell's segments", () => {
    // The re-activation rolls the Bombard's Recharge d6 (6: recharges).
    const { room, send, shot, cmd } = setup([...SHOT, 6, ...SHOT]);
    send({ ...shot, sites: [squareCell(11, 8), squareCell(12, 8)] });
    // A later Bombard turn, re-loaded directly (the Recharge 6+ gate is `decisions/0176`'s, proven
    // elsewhere), fires again.
    cmd({ type: "set_activation", activation: freshActivation("npc") });
    cmd({ type: "activate_unit", combatantId: "boss" });
    cmd({ type: "apply_resolved", kind: "manual", steps: [{ op: "status_add", target: "boss", status: MARKER }] });
    send({ ...shot, sites: [squareCell(9, 7), squareCell(9, 9)] });
    expect(debrisIds(room)).toEqual([`boss:${GROUP}:0:0`, `boss:${GROUP}:0:1`, `boss:${GROUP}:1:0`, `boss:${GROUP}:1:1`]);
  });
});
