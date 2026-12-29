/**
 * OVERWATCH'S UNDO/REDO INTERACTIONS (`decisions/0100` D2 + D3, `encounter-shared-undo` Phase 1
 * "Overwatch two-unit proof"), over the real ws stack. Ported from `cli/scripts/overwatch-undo.sh`.
 *
 * Scene A: a move that halts on the watcher's Overwatch offer commits nothing, not even an undo
 * entry. Once the watcher's shot has resolved and the move has gone through with `take`, the
 * reaction and the move are two undo units: undo #1 pops the move and keeps the shot's damage (RAW
 * resolves the shot before the move), undo #2 restores pre-shot HP. Redo walks both forward.
 *
 * Scene B: an Overwatch shot that destroys its target and spawns the wreck is ONE undo and ONE
 * redo (outcome batching covers the reaction's resolution and its wreck-conversion follow-up).
 *
 * Each scene gets its own world and dice, as the script's `world_down`/`world_up` did, so Scene
 * A's Brace round-trip draws can't shift Scene B's rolls. Scene A's stream: the shot that halts on
 * Brace draws d20 19, the Engaged Difficulty d6 6 and damage 1d6 6; the declined re-fire draws the
 * same three again (19 − 6 = 13 beats Evasion 8, a hit for 6). The last three 6s are padding. Scene
 * B's dice are the script's, verbatim.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

let world: ProofWorld | undefined;
afterEach(async () => {
  await world?.down();
  world = undefined;
});

const at = (x: number, y: number) => ({ grid: "square", x, y });

async function show(gm: Lvtt, enc: string): Promise<Record<string, any>> {
  return expectOk(await gm("encounter", "show", "--encounter", enc, "--json")).json!;
}

async function rosterMech(gm: Lvtt, callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", `${callsign} Pilot`, "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${callsign}-mech`, "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));
  return pilot;
}

test("Scene A: the Overwatch interrupt is two clean undo steps, and an unanswered halt commits nothing", async () => {
  world = await ProofWorld.up({ dice: [19, 6, 6, 19, 6, 6], packs: [NPC_PACK_FIXTURE] });
  const gm = world.gm;
  const ENC = "owud-interrupt";
  const PROMPT_ID = "move_checkpoint:overwatch:watcher";
  const mover = async () => (await show(gm, ENC)).state.combatants.mover;

  // Mover (PC Everest) at (0,0); watcher (a real hostile NPC, so the offer raises) at (1,0),
  // inside the Assault Rifle's default Threat 1.
  const pilot = await rosterMech(gm, "Mover");
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Mover", "--combatant-id", "mover", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "mover", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "add", "--npc", "assault", "--tier", "1", "--name", "Watcher", "--combatant-id", "watcher", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "watcher", "--to", "1,0", "--encounter", ENC));
  expectOk(await gm("encounter", "edit-base", "--combatant", "watcher", "--weapon", "mw_assault_rifle", "--encounter", ENC));
  const rifle = ((await show(gm, ENC)).state.combatants.watcher.base.weapons as any[]).find((w) => w.name === "Assault Rifle");
  expect(rifle, "watcher armed with an Assault Rifle").toBeDefined();
  const wkey: string = rifle.instanceId ?? rifle.id;
  const hp0: number = (await mover()).current.hp;

  expectOk(await gm("encounter", "activate-unit", "mover", "--encounter", ENC));
  const undoBeforeHalt = (await show(gm, ENC)).undoState;

  // 1. The unanswered move halts on the offer, the mover stays put, and undoState is identical.
  const halt = expectNeedsDecision(await gm("encounter", "move", "--combatant", "mover", "--to", "2,0", "--encounter", ENC, "--json"));
  expect(halt.json!.needsDecision.promptId).toBe(PROMPT_ID);
  const afterHalt = await show(gm, ENC);
  expect(afterHalt.state.combatants.mover.pos).toEqual(at(0, 0));
  expect(afterHalt.undoState).toEqual(undoBeforeHalt);

  // 2. The watcher's real Overwatch shot, with the mover still at (0,0). The mover's Brace is
  // live (granted on activation), so the shot halts on it first; decline and fire again.
  const shot = expectNeedsDecision(await gm("encounter", "attack", "watcher", "mover", "--overwatch", "--weapon", wkey, "--encounter", ENC, "--json"));
  expect(shot.json!.needsDecision.promptId).toStartWith("brace:mover");
  expectOk(await gm("encounter", "attack", "watcher", "mover", "--overwatch", "--weapon", wkey, "--choice", "brace:mover=decline", "--encounter", ENC));
  const afterShot = await mover();
  expect(afterShot.current.hp).toBeLessThan(hp0);
  expect(afterShot.pos).toEqual(at(0, 0));

  // Re-submit the move with `take`: the offer clears and the move goes through.
  expectOk(await gm("encounter", "move", "--combatant", "mover", "--to", "2,0", "--choice", `${PROMPT_ID}=take`, "--encounter", ENC));
  const afterMove = await mover();
  const hpPostShot: number = afterMove.current.hp;
  expect(hpPostShot).toBeLessThan(hp0);
  expect(afterMove.pos).toEqual(at(2, 0));

  // 3. Undo #1 pops the move; the shot's damage stays.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const afterUndo1 = await mover();
  expect(afterUndo1.pos).toEqual(at(0, 0));
  expect(afterUndo1.current.hp).toBe(hpPostShot);

  // 4. Undo #2 rewinds the whole reaction outcome.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expect((await mover()).current.hp).toBe(hp0);
  // The undoState equality in step 1 compares only { canUndo, undoLabel, ... }, which a phantom
  // entry under an identical label would not change. Walk one further: the next undo must be the
  // activation itself (turn back to idle), so nothing sits between it and the reaction. Redo it.
  expect((await show(gm, ENC)).state.activation.turn).toMatchObject({ phase: "acting", actor: "mover" });
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  expect((await show(gm, ENC)).state.activation.turn).toEqual({ phase: "idle" });
  expectOk(await gm("encounter", "redo", "--encounter", ENC));
  expect((await show(gm, ENC)).state.activation.turn).toMatchObject({ phase: "acting", actor: "mover" });

  // Redo both: the reaction, then the move.
  expectOk(await gm("encounter", "redo", "--encounter", ENC));
  expectOk(await gm("encounter", "redo", "--encounter", ENC));
  const afterRedo = await mover();
  expect(afterRedo.current.hp).toBe(hpPostShot);
  expect(afterRedo.pos).toEqual(at(2, 0));
});

test("Scene B: an Overwatch shot that destroys and wrecks its target is one undo and one redo", async () => {
  // Softening hit: d20=15 hits, 1d6=4 zeroes HP 1, one structure d6=6 -> Glancing Blow (4->3).
  // Destroying hit: d20=15, 1d6=4, two structure d6 of 1 -> Crushing Hit -> destroyed.
  world = await ProofWorld.up({ dice: [15, 4, 6, 15, 4, 1, 1] });
  const gm = world.gm;
  const ENC = "owud-destroy";
  const victim = async () => {
    const s = (await show(gm, ENC)).state;
    return { ...s.combatants.victim, wreck: s.combatants["victim:wreck"] };
  };

  // atk, victim, watcher: plain roster Everests (FALLBACK_WEAPON 1d6). A manually issued
  // --overwatch attack needs no hostility.
  const units: [id: string, callsign: string, name: string][] = [
    ["atk", "Atk", "Atk"],
    ["victim", "Victim", "Victim"],
    ["watcher", "Watcher2", "Watcher"],
  ];
  for (const [id, callsign, name] of units) {
    const pilot = await rosterMech(gm, callsign);
    expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", name, "--combatant-id", id, "--encounter", ENC));
  }
  expectOk(await gm("encounter", "place", "--combatant", "atk", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "victim", "--to", "1,0", "--encounter", ENC));
  expectOk(await gm("encounter", "place", "--combatant", "watcher", "--to", "2,0", "--encounter", ENC));

  // 1. Softening hit, a plain attack: Structure 4 -> 3.
  expectOk(await gm("encounter", "set-hp", "--combatant", "victim", "--hp", "1", "--encounter", ENC));
  expectOk(await gm("encounter", "attack", "atk", "victim", "--encounter", ENC, "--json"));
  const structPre: number = (await victim()).current.structure;
  expect(structPre).toBe(3);

  // 2. The destroying hit, as the watcher's Overwatch reaction: destroyed, off the map, wreck spawned.
  expectOk(await gm("encounter", "set-hp", "--combatant", "victim", "--hp", "1", "--encounter", ENC));
  const r = expectOk(await gm("encounter", "attack", "watcher", "victim", "--overwatch", "--encounter", ENC, "--json"));
  expect(r.json!.destroyed).toBe(true);
  const post = await victim();
  expect(post.pos ?? null).toBeNull();
  expect(post.wreck).toBeDefined();

  // 3. ONE undo restores the full pre-shot state: structure, HP 1, (1,0), no wreck.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const undone = await victim();
  expect(undone.current.structure).toBe(structPre);
  expect(undone.current.hp).toBe(1);
  expect(undone.pos).toEqual(at(1, 0));
  expect(undone.wreck).toBeUndefined();

  // 4. ONE redo restores the whole destroy + wreck outcome.
  expectOk(await gm("encounter", "redo", "--encounter", ENC));
  const redone = await victim();
  expect(redone.current.structure).toBe(post.current.structure);
  expect(redone.current.hp).toBe(post.current.hp);
  expect(redone.pos ?? null).toBeNull();
  expect(redone.wreck).toBeDefined();
});
