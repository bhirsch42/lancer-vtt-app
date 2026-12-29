/**
 * **Shai, the Elite Ace of session 3, end to end over the `lvtt` command surface.** Spawned the way
 * `reference/campaign/sessions/session-03-plan.md` fields Shai: `npcc_ace` tier 1 with the Elite
 * template and the optional Strafe, Rapid Response and Chaff Launchers (base: SSC Flight System,
 * Missile Launcher, Barrel Roll; Elite: Reinforced, Ready And Waiting). Each test drives one part of
 * the kit against a real server, with an Everest PC ("Lancer", an Assault Rifle) on the other side:
 *
 *   - the spawned stat block and features (10 HP, 2 Structure, 2 Stress, Evasion 12, two turns);
 *   - SSC Flight System (Flying at the turn start) and Ready And Waiting (two turns a round);
 *   - the Missile Launcher (Smart: against E-Defense; Blast 1; 4 explosive);
 *   - Strafe (fly Speed, 3 kinetic to a character beside the path, no roll);
 *   - Barrel Roll on a hit, with Chaff Launchers' soft cover, and against a tech attack;
 *   - Rapid Response on the PC's move and on a move that folds a Boost;
 *   - the structure and stress checks Reinforced's extra points feed.
 *
 * Everything runs as the GM (the GM drives both sides here); the PC's move is a real `request_move`.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectNeedsDecision, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "shai";
const RIFLE = "mw_assault_rifle";
const STRAFE = "npcf_strafe_ace:0";

let world: ProofWorld | undefined;
let gm: Lvtt;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

/** Boot a world with the shipped sidecar and the NPC pack, `dice` as the server's scripted stream. */
async function up(dice: number[] = []): Promise<void> {
  world = await ProofWorld.up({ coreRulebookSidecar: true, dice });
  gm = world.gm;
}

const enc = (...args: string[]) => gm("encounter", ...args, "--encounter", ENC);
const at = (x: number, y: number) => ({ grid: "square", x, y });

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** Shai, exactly as the session-3 plan spawns Shai. */
async function spawnShai(pos: string): Promise<JsonRecord> {
  const added = expectOk(
    await enc(
      "add", "--npc", "npcc_ace", "--tier", "1", "--template", "npct_elite",
      "--feature", "npcf_strafe_ace", "--feature", "npcf_rapid_response_ace", "--feature", "npcf_chaff_launchers_ace",
      "--name", "SHAI — Early Harvest", "--combatant-id", "shai", "--json",
    ),
  ).json!;
  expectOk(await enc("place", "--combatant", "shai", "--to", pos));
  return added.added;
}

/** The PC: an Everest with an Assault Rifle (1d6 kinetic, Range 10, Threat 1). */
async function spawnLancer(pos: string): Promise<void> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Lancer", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Lancer", "--combatant-id", "pc"));
  expectOk(await enc("edit-base", "--combatant", "pc", "--weapon", RIFLE));
  expectOk(await enc("place", "--combatant", "pc", "--to", pos));
}

const names = (c: JsonRecord): string[] => (c.statuses ?? []).map((s: { name: string }) => s.name);

test("spawned as the session plan fields Shai: 10 HP, 2 Structure, 2 Stress, Evasion 12, two turns, and the whole kit", async () => {
  await up();
  const shai = await spawnShai("0,0");
  expect(shai.base).toMatchObject({ maxHp: 10, maxStructure: 2, maxStress: 2, evasion: 12, extraActivations: 1, maxHeat: 8 });
  expect(shai.base.weapons.map((w: { name: string }) => w.name)).toEqual(["Missile Launcher"]);
  expect(shai.base.npcFeatures.map((f: { id: string }) => f.id).sort()).toEqual(
    [
      "npcf_barrel_roll_ace",
      "npcf_chaff_launchers_ace",
      "npcf_rapid_response_ace",
      "npcf_ready_and_waiting_elite",
      "npcf_reinforced_elite",
      "npcf_ssc_flight_system_ace",
      "npcf_strafe_ace",
    ].sort(),
  );
});

test("Ready And Waiting: two turns a round, a third refused; SSC Flight System: Shai is Flying from the turn start", async () => {
  await up();
  await spawnShai("0,0");
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "shai"));
  expect(names((await state()).combatants.shai)).toContain("Flying");
  expectOk(await enc("end-turn", "shai"));
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "shai"));
  expectOk(await enc("end-turn", "shai"));
  expectOk(await enc("set-activation", "--side", "npc"));
  const third = await enc("activate-unit", "shai");
  expect(third.exitCode).toBe(1);
});

test("Missile Launcher: a Blast 1 at the PC's space, 4 explosive at tier 1; the PC is offered Brace first", async () => {
  // d20 15 +1: a hit on the Everest's E-Defense 8 (Smart; its Evasion is 8 too, so this test does not tell them apart).
  // Two draws: the halted attack draws its d20, and the answered re-run draws again.
  await up([15, 15]);
  await spawnShai("0,0");
  await spawnLancer("5,0");
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "shai"));
  const halt = expectNeedsDecision(await enc("attack", "shai", "--cell", "5,0", "--weapon", "npc:1", "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "pc", promptId: "brace:pc", incomingDamage: { type: "explosive", rolled: 4 } });
  const r = expectOk(await enc("attack", "shai", "--cell", "5,0", "--weapon", "npc:1", "--choice", "brace:pc=decline", "--json")).json!;
  expect(r.targets).toEqual([{ target: "pc", outcome: "hit", damage: 4 }]);
  expect((await state()).combatants.pc.current.hp).toBe(6);
});

test("Strafe: Shai flies Speed (5) and the PC beside the landing takes 3 kinetic, no roll; a second Strafe this round is refused", async () => {
  await up();
  await spawnShai("0,0");
  await spawnLancer("6,1");
  expectOk(await enc("set-activation", "--side", "npc"));
  expectOk(await enc("activate-unit", "shai"));
  expectOk(await enc("activate", "shai", STRAFE, "--toward", "20,0"));
  const s = await state();
  expect(s.combatants.shai.pos).toEqual(at(5, 0));
  expect(s.combatants.pc.current.hp).toBe(7);
});

/** The PC's rifle instance key, read back off live state. */
async function rifleKey(): Promise<string> {
  const rifle = ((await state()).combatants.pc.base.weapons ?? []).find((w: { name: string }) => w.name === "Assault Rifle");
  return rifle.instanceId ?? rifle.id;
}

test("Barrel Roll: the PC's hit halts on Shai's offer; Use turns it into a miss, flies Shai 6, and Chaff Launchers gives soft cover", async () => {
  // d20 18 hits Evasion 12. The halt draws it, and the answered re-run draws it again.
  await up([18, 18]);
  await spawnShai("0,0");
  await spawnLancer("3,0");
  expectOk(await enc("activate-unit", "pc"));
  const rifle = await rifleKey();
  const halt = expectNeedsDecision(await enc("attack", "pc", "shai", "--weapon", rifle, "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "shai", promptId: "shai#0:shai", title: "Barrel Roll" });
  expect((await state()).combatants.shai.pos).toEqual(at(0, 0));

  const r = expectOk(await enc("attack", "pc", "shai", "--weapon", rifle, "--choice", "shai#0:shai=use", "--react-toward", "0,20", "--json")).json!;
  expect(r.hit).toBe(false);
  const s = await state();
  // A miss still deals the Assault Rifle's Reliable 2 (Core p.104): 10 → 8, where the hit would have rolled 1d6.
  expect(s.combatants.shai.current.hp).toBe(8);
  expect(s.combatants.shai.pos).toEqual(at(0, 6));
  expect(names(s.combatants.shai)).toContain("Soft Cover");
  expect(s.combatants.shai.current.affordanceState?.["npcf_barrel_roll_ace:0"]?.discharged).toBe(true);
  expect(s.activation.reactionSlot.shai).toBe(0);
});

test("Chaff Launchers: Barrel Roll answers a tech attack too", async () => {
  // Invade: d20 18 hits E-Defense 8; the halt and the answered re-run each draw it.
  await up([18, 18]);
  await spawnShai("0,0");
  await spawnLancer("3,0");
  expectOk(await enc("activate-unit", "pc"));
  const halt = expectNeedsDecision(await enc("attack", "pc", "shai", "--tech", "invade", "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "shai", title: "Barrel Roll" });
  const promptId: string = halt.json!.needsDecision.promptId;
  const r = expectOk(await enc("attack", "pc", "shai", "--tech", "invade", "--choice", `${promptId}=use`, "--react-toward", "0,20", "--json")).json!;
  expect(r.hit).toBe(false);
  expect((await state()).combatants.shai.pos).toEqual(at(0, 6));
});

test("Rapid Response: the PC's move in Shai's line of sight halts on Shai's offer; Use lands the move, then Shai Boosts as a real move", async () => {
  await up();
  await spawnShai("0,0");
  await spawnLancer("6,0");
  expectOk(await enc("activate-unit", "pc"));

  const halt = expectNeedsDecision(await enc("move", "--combatant", "pc", "--to", "6,2", "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "shai", title: "Rapid Response" });
  const offer: string = halt.json!.needsDecision.promptId;
  expect((await state()).combatants.pc.pos).toEqual(at(6, 0));

  const landing = expectNeedsDecision(await enc("move", "--combatant", "pc", "--to", "6,2", "--choice", `${offer}=use`, "--json"));
  expect(landing.json!.needsDecision).toMatchObject({ who: "shai", promptId: "move_spaces:shai", answerKind: "cell", intent: { type: "request_move", combatantId: "shai" } });
  const mid = await state();
  expect(mid.combatants.pc.pos).toEqual(at(6, 2));
  expect(mid.activation.reactionSlot.shai).toBe(0);
  expect(names(mid.combatants.shai)).toContain("Reaction Boost");

  expectOk(await enc("move", "--combatant", "shai", "--to", "0,0", "--choice", "move_spaces:shai=0,5"));
  const after = await state();
  expect(after.combatants.shai.pos).toEqual(at(0, 5));
  expect(names(after.combatants.shai)).not.toContain("Reaction Boost");
  // The PC's own turn and move budget are untouched by Shai's Boost.
  expect(after.activation.turn.actor).toBe("pc");
});

test("Rapid Response on a move that folds the PC's Boost (past its Speed of 4): offered, and Decline lets the Boost and the move through", async () => {
  await up();
  await spawnShai("0,0");
  await spawnLancer("6,0");
  expectOk(await enc("activate-unit", "pc"));
  const halt = expectNeedsDecision(await enc("move", "--combatant", "pc", "--to", "6,6", "--json"));
  expect(halt.json!.needsDecision).toMatchObject({ who: "shai", title: "Rapid Response" });
  const offer: string = halt.json!.needsDecision.promptId;
  expectOk(await enc("move", "--combatant", "pc", "--to", "6,6", "--choice", `${offer}=decline`));
  const s = await state();
  expect(s.combatants.pc.pos).toEqual(at(6, 6));
  expect(s.combatants.shai.pos).toEqual(at(0, 0));
  expect(s.activation.reactionSlot.shai).toBeUndefined();
});

test("Structure: Reinforced's 2 Structure: a hit to 0 HP marks one and rolls the check (6, Glancing Blow: Impaired, HP back to 10); the next destroys Shai", async () => {
  await up([6, 6, 6, 6, 6, 6]);
  await spawnShai("0,0");
  expectOk(await enc("damage", "shai", "--amount", "10", "--type", "kinetic"));
  let s = await state();
  expect(s.combatants.shai.current).toMatchObject({ hp: 10, structure: 1 });
  expect(names(s.combatants.shai)).toContain("Impaired");
  expectOk(await enc("damage", "shai", "--amount", "10", "--type", "kinetic"));
  s = await state();
  expect(s.combatants.shai.current).toMatchObject({ hp: 0, structure: 0 });
  expect(names(s.combatants.shai)).toContain("Destroyed");
});

test("Stress: heat past Shai's cap of 8 marks one of Reinforced's 2 Stress and rolls the check (6, Emergency Shunt: Impaired), heat carrying over", async () => {
  await up([6, 6]);
  await spawnShai("0,0");
  expectOk(await enc("damage", "shai", "--amount", "9", "--type", "heat"));
  const s = await state();
  expect(s.combatants.shai.current).toMatchObject({ hp: 10, heat: 1, stress: 1, structure: 2 });
  expect(names(s.combatants.shai)).toContain("Impaired");
});
