/**
 * A BLAST CATCHING TWO MECHS ASKS EACH OF THEM, IN TURN, WHETHER THEY BRACE (`area-attack-reaction-offers`
 * Phase 1), end to end through a real `lvtt encounter drive` subprocess and authoritative state.
 * Ported from `cli/scripts/area-brace.sh`.
 *
 * The defect this proves closed: `resolveAreaAttack` forced `interactive: false` onto every
 * sub-resolution, so a character caught in a Blast was declined for silently. RAW (Core p.73) lets
 * them Brace. The prompts are sequential (D1, `decisions/0094`): halt on t1 → answer → halt on t2 →
 * answer → resolve. The second prompt's existence is the claim.
 *
 * Why a drive session and not `--choice` re-runs: only the drive session's `{"op":"answer"}`
 * re-submits the echoed intent with its recorded dice, so the prompt path has to be proven here.
 * `area-cap-consume` owns the replay path. The session is the GM's: these combatants have no
 * controller slot, so the GM is the only prompt recipient.
 *
 * Scene: one Mortar (`mw_mortar`, Blast 1, 1d6+1 explosive) aimed at t1@(5,5) with t2@(6,5).
 * Nothing is pre-seeded: t1's reaction ledger is asserted untouched before the shot.
 *
 * Dice (verbatim from the script): base 1d6 = 5 → 6 damage; crit-ext 1d6 = 2 (drawn, unused);
 * t1 d20 = 15 (hit); t2 d20 = 16 (hit). No difficulty die: `tg_inaccurate` is a sidecar overlay
 * and this world stages no sidecar. t1 Braces → ceil(6/2) = 3; t2 declines → 6. The trailing 1s are
 * a re-draw tripwire (a fresh draw would give a wrong number, not a crash).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "area-brace";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [5, 2, 15, 16, 1, 1, 1, 1, 1, 1, 1, 1] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function state(): Promise<Record<string, any>> {
  return expectOk(await gm("encounter", "show", "--encounter", ENC, "--json")).json!.state;
}

const hasBraced = (c: { statuses: { name: string }[] }) => c.statuses.some((s) => s.name === "Braced");

type Step = { op: string; target?: string; preMitigation?: number; final?: number; resisted?: boolean };

test("a Blast asks each caught mech in turn, replays its dice, applies each answer, and undoes as one", async () => {
  // Roster pilot + Everest mech: the spawn source for all three combatants.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Mortarman", "--name", "Blast Test Pilot", "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Stonewall", "--json")).json!.mechId as string;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Gunner + two MECH targets (NPCs can't Brace, Core p.85). t2 is Chebyshev 1 from t1.
  expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", "Gunner", "--combatant-id", "atk", "--encounter", ENC));
  for (const t of ["t1", "t2"]) {
    expectOk(await gm("encounter", "add", "--pilot", pilot, "--mech", "0", "--name", `Target ${t.slice(1)}`, "--combatant-id", t, "--encounter", ENC));
  }
  // The Everest equips no weapons, so the spliced Mortar is `manual:0`.
  expectOk(await gm("encounter", "edit-base", "--combatant", "atk", "--weapon", "mw_mortar", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "atk", "--to", "0,0", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "t1", "--to", "5,5", "--encounter", ENC));
  expectOk(await gm("encounter", "move", "--combatant", "t2", "--to", "6,5", "--encounter", ENC));
  const s0 = await state();
  const hp0 = s0.combatants.t1.current.hp as number;
  expect(s0.combatants.t2.current.hp).toBe(hp0);

  // 2. Nothing is seeded: the only thing that can spend t1's reaction is this Blast's batch.
  expect(s0.activation.reactionSlot?.t1 ?? 1, "t1's reaction slot is spent before the shot").toBe(1);
  expect(s0.activation.reactionUses?.t1?.brace ?? 0, "t1 already Braced this round").toBe(0);

  // 3. The attacker's turn is 'acting', so the reaction registry is live.
  expectOk(await gm("encounter", "activate-unit", "atk", "--encounter", ENC));

  // 4. The real subprocess: NDJSON ops in, NDJSON events out; stdin EOFs and it exits 0.
  const stdin = [
    { op: "intent", id: "fire", intent: { type: "request_attack", attacker: "atk", weapon: "manual:0", target: { kind: "unit", id: "t1" }, accuracy: 0 } },
    { op: "state", id: "mid" },
    { op: "answer", id: "ans1", promptId: "brace:t1", optionId: "brace" },
    { op: "answer", id: "ans2", promptId: "brace:t2", optionId: "decline" },
  ]
    .map((o) => JSON.stringify(o))
    .join("\n");
  const drive = expectOk(await world.binary({ LVTT_HOST_KEY: "gm" })(["encounter", "drive", "--encounter", ENC], { stdin: `${stdin}\n` }));
  const events = drive.stdout
    .split("\n")
    .filter((l) => l.trim() !== "")
    .map((l) => JSON.parse(l) as Record<string, any>);
  const ctx = `drive stdout:\n${drive.stdout}`;

  // 5. The event stream.
  expect(events.some((e) => e.event === "ready"), `no 'ready' event\n${ctx}`).toBe(true);

  // Halt 1: the first caught mech is asked, with the damage already rolled.
  const p1 = events.find((e) => e.event === "prompt" && e.id === "fire");
  expect(p1, `the Blast did not halt on its first caught mech\n${ctx}`).toBeDefined();
  expect(p1!.prompt.promptId).toBe("brace:t1");
  expect(p1!.prompt.who, "the DEFENDER decides").toBe("t1");
  expect(p1!.prompt.options?.map((o: { id: string }) => o.id)).toEqual(["brace", "decline"]);
  expect(p1!.prompt.intent.recordedDice, "pool 5, crit-ext 2, t1's d20 15").toEqual([5, 2, 15]);
  expect(p1!.prompt.incomingDamage).toEqual({ type: "explosive", rolled: 6, ifDeclined: 6, ifReacted: 3 });

  // The halt is real: a mid-flight read shows nothing applied.
  const mid = events.find((e) => e.event === "applied" && e.id === "mid");
  expect(mid, `no mid-flight 'state' read\n${ctx}`).toBeDefined();
  for (const id of ["t1", "t2"]) {
    const c = mid!.state.combatants[id];
    expect(c.current.hp, `${id} HP changed at halt time`).toBe(c.base.maxHp);
  }
  expect(mid!.state.activation.reactionSlot?.t1 ?? 1, "t1's reaction spent at halt time").toBe(1);

  // Halt 2, THE CLAIM: t1's answer re-halts on t2 instead of committing the attack.
  const p2 = events.find((e) => e.event === "prompt" && e.id === "ans1");
  expect(p2, `t1's answer did NOT re-halt on t2: the second caught mech was never asked\n${ctx}`).toBeDefined();
  expect(p2!.prompt.promptId).toBe("brace:t2");
  expect(p2!.prompt.who).toBe("t2");
  expect(p2!.prompt.intent.recordedDice, "the first three REPLAYED, plus t2's own d20 16").toEqual([5, 2, 15, 16]);
  expect(p2!.prompt.intent.choices, "t1's recorded answer rides the echoed intent").toEqual({ "brace:t1": "brace" });

  // The resolution: each caught mech got the outcome it chose.
  const resolved = events.find((e) => e.event === "resolved" && e.id === "ans2");
  expect(resolved, `the second answer did not resolve the attack\n${ctx}`).toBeDefined();
  // Both answered prompts ride the resolution (Phase 2.2, D4), in fan-out id order.
  expect(resolved!.resolutionPromptIds).toEqual(["brace:t1", "brace:t2"]);
  const steps = resolved!.resolutionSteps as Step[];
  expect(steps.filter((s) => s.op === "to_hit"), "the template caught two characters").toHaveLength(2);
  // A `damage` step names no target; its owner is the `hp_delta` that follows it.
  const dmgOn = (id: string): Step => {
    const at = steps.findIndex((s) => s.op === "hp_delta" && s.target === id);
    expect(at, `no hp_delta for ${id}`).toBeGreaterThanOrEqual(0);
    const before = steps.slice(0, at).findLast((s) => s.op === "damage");
    expect(before, `no damage step preceding ${id}'s hp_delta`).toBeDefined();
    return before!;
  };
  const d1 = dmgOn("t1");
  const d2 = dmgOn("t2");
  expect(d1.preMitigation, "the PRE-PROMPT pool, not a re-roll").toBe(6);
  expect(d1.resisted, "Brace's Resistance applied to t1").toBe(true);
  expect(d1.final, "ceil(6/2)").toBe(3);
  expect(d2.resisted, "t2 DECLINED; the answer leaked across the fan-out").not.toBe(true);
  expect(d2.final, "t2 declined: the whole 6").toBe(6);

  // 6. Authoritative state: halved + Braced + reaction spent for t1, untouched for t2.
  const s1 = await state();
  expect(hp0 - s1.combatants.t1.current.hp, "t1 damage (Braced)").toBe(3);
  expect(hp0 - s1.combatants.t2.current.hp, "t2 damage (declined)").toBe(6);
  expect(s1.activation.reactionSlot?.t1, "t1's global reaction slot").toBe(0);
  expect(s1.activation.reactionUses?.t1?.brace, "t1's 1/round brace cap").toBe(1);
  expect(hasBraced(s1.combatants.t1), "t1 carries Braced").toBe(true);
  expect(hasBraced(s1.combatants.t2), "t2 declined but carries Braced").toBe(false);
  expect(s1.activation.reactionSlot?.t2 ?? 1, "t2's reaction moved").toBe(1);
  expect(s1.activation.reactionUses?.t2?.brace ?? 0, "t2's brace uses moved").toBe(0);

  // 7. One undo rewinds the whole chain: the spend rides the same apply_resolved as the damage.
  expectOk(await gm("encounter", "undo", "--encounter", ENC));
  const s2 = await state();
  expect(s2.combatants.t1.current.hp).toBe(hp0);
  expect(s2.combatants.t2.current.hp).toBe(hp0);
  expect(s2.activation.reactionSlot?.t1 ?? 1, "t1's reaction refunded").toBe(1);
  expect(s2.activation.reactionUses?.t1?.brace ?? 0, "t1's brace use refunded").toBe(0);
  expect(hasBraced(s2.combatants.t1), "Braced removed by undo").toBe(false);
});
