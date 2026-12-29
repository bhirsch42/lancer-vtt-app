/**
 * Leader's Leadership Dice pool over the `lvtt` command surface. RAW (Field Commander): "Gain 3
 * Leadership Dice ... 1/turn, on your turn as a free action, you may issue an order to an allied PC
 * ... and give them a Leadership Die. ... Leadership dice are consumed when expended." Open Channels
 * (rank 2): "Gain 5 Leadership Dice instead of 3; additionally, you can now issue a command as a
 * reaction at the start of any other player's turn, any number of times per round."
 *
 * The pool is a Limited pool frozen at spawn (`freezeTalentAffordances`) on the shared slot
 * `t_leader`, spent one die per order or command.
 *   1. Rank 1: three orders over three rounds, a second order in one turn refused, the fourth
 *      order refused because the pool is empty.
 *   2. Rank 2: the pool is 5 on both actions; orders and reaction commands draw it down together,
 *      and the sixth die is refused.
 *
 * Runs on the shipped core-rulebook sidecar as the GM. No dice are drawn.
 */
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "leadership-dice";
const EVEREST = "mf_standard_pattern_i_everest";

let world: ProofWorld | undefined;
let gm: Lvtt;

afterEach(async () => {
  await world?.down();
  world = undefined;
});

const enc: Lvtt = (...args) => gm("encounter", ...args, "--encounter", ENC);

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** The leader's spent dice: the shared pool slot's `uses`. */
const spent = async (): Promise<number> => (await state()).combatants.ldr.current.affordanceState?.t_leader?.uses ?? 0;

async function buildEverest(callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!.pilotId as string;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `${callsign} Rig`, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", EVEREST));
  return pilot;
}

/** A Leader at `rank`, an allied Everest and a distant NPC, deployed and placed. */
async function setup(rank: number): Promise<void> {
  world = await ProofWorld.up({ coreRulebookSidecar: true });
  gm = world.gm;
  const leader = await buildEverest("Leader");
  if (rank > 1) expectOk(await gm("roster", "set-level", "--pilot", leader, "--level", String(rank - 1)));
  expectOk(await gm("roster", "set-talent", "--pilot", leader, "--talent", "t_leader", "--rank", String(rank)));
  const ally = await buildEverest("Ally");
  expectOk(await enc("add", "--pilot", leader, "--mech", "0", "--name", "Leader", "--combatant-id", "ldr"));
  expectOk(await enc("add", "--pilot", ally, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("place", "--combatant", "ldr", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "ally", "--to", "2,0"));
  expectOk(await enc("place", "--combatant", "foe", "--to", "10,10"));
}

/** Play one round: each unit takes its turn in whatever order the sides alternate, running its handler inside the turn, then the round ends. */
async function playRound(turns: Partial<Record<"ldr" | "ally", () => Promise<void>>>): Promise<void> {
  const left = new Set(["ldr", "ally", "foe"]);
  while (left.size > 0) {
    let took = false;
    for (const candidate of left) {
      if ((await enc("activate-unit", candidate)).exitCode !== 0) continue;
      await turns[candidate as "ldr" | "ally"]?.();
      expectOk(await enc("end-turn", candidate));
      left.delete(candidate);
      took = true;
      break;
    }
    expect(took, `no unit could take a turn (left: ${[...left].join(", ")})`).toBe(true);
  }
  expectOk(await enc("end-round"));
}

const order = () => enc("activate", "ldr", "t_leader:1", "--target", "ally");
const command = () => enc("activate", "ldr", "t_leader:2", "--target", "ally");

test("rank 1: three dice, one order a turn, and the fourth order is refused", async () => {
  await setup(1);
  const base = (await state()).combatants.ldr.base;
  expect(base.affordances).toContainEqual({ key: "t_leader:1", source: { kind: "effect", entityId: "t_leader:1" }, limited: { max: 3, pool: "t_leader" } });

  for (let round = 1; round <= 3; round++) {
    await playRound({
      ldr: async () => {
        expectOk(await order());
        expect(await spent()).toBe(round);
        // 1/turn: a second order in the same turn is refused and spends nothing.
        expectRejected(await enc("activate", "ldr", "t_leader:1", "--target", "ally", "--json"), "once per turn");
        expect(await spent()).toBe(round);
      },
    });
  }
  expect((await state()).combatants.ally.statuses.map((s: { name: string }) => s.name)).toContain("Leadership Die");

  // Round 4: the pool is empty.
  await playRound({
    ldr: async () => {
      expectRejected(await enc("activate", "ldr", "t_leader:1", "--target", "ally", "--json"), "t_leader:1");
    },
  });
  expect(await spent()).toBe(3);
});

test("rank 2: one pool of five dice shared by Issue Order and the Issue Command reaction", async () => {
  await setup(2);
  const affordances = (await state()).combatants.ldr.base.affordances as JsonRecord[];
  for (const key of ["t_leader:1", "t_leader:2"]) {
    expect(affordances.find((a) => a.key === key)?.limited).toEqual({ max: 5, pool: "t_leader" });
  }

  // Rounds 1 and 2: an order on the leader's turn, a command on the ally's. Four dice.
  for (let round = 1; round <= 2; round++) {
    await playRound({ ldr: async () => void expectOk(await order()), ally: async () => void expectOk(await command()) });
    expect(await spent()).toBe(round * 2);
  }
  // Round 3: the fifth die on an order, then the command has none left.
  await playRound({
    ldr: async () => void expectOk(await order()),
    ally: async () => void expectRejected(await enc("activate", "ldr", "t_leader:2", "--target", "ally", "--json"), "t_leader"),
  });
  expect(await spent()).toBe(5);
});
