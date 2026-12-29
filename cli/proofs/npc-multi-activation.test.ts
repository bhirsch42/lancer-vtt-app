/**
 * The ELITE template's `activations: +1` bonus (`npcf_ready_and_waiting_elite`, "takes two separate
 * turns each round") is a live, hard-enforced engine rule (`decisions/0071`). Ported from
 * `cli/scripts/npc-multi-activation.sh`.
 *
 * A spawned ELITE freezes `base.extraActivations === 1`, so its `maxActivations` is 2. Through the
 * ordinary `activate-unit`/`end-turn` verbs only (never `set-activation`), the round alternates
 * p1 → n1 → p2 → n1: after its first turn n1 stays out of `activated` (gated entry, D1) and the side
 * flips to the PC side; its second turn fills the tally and completes the round. The CLI encounter
 * view renders `act 1/2` then `act 2/2` for n1 and no badge for an ordinary mech. `end-round` then
 * resets the round-scoped tally.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "npc-multi-act";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
  // The script staged the NPC pack in a side directory passed via `--packs` (the server never loads it).
  packs = await mkdtemp(join(tmpdir(), "lvtt-multi-act-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, "lancer-npc-data-v3.lcp"));
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function activation(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state.activation;
}

/** The human `encounter show` render (the `act <used>/<max>` badge is the claim). */
async function render(): Promise<string> {
  return expectOk(await enc("show")).stdout;
}

test("npc-multi-activation: an ELITE takes two hard-enforced turns per round with alternation intact, and the view badges it", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Big Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy 2 PC mechs + 1 ELITE NPC; the ELITE freezes extraActivations === 1 at spawn.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Vanguard", "--combatant-id", "p1"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Skirmisher", "--combatant-id", "p2"));
  const added = expectOk(
    await enc("add", "--npc", "ace", "--tier", "1", "--template", "elite", "--packs", packs, "--name", "Elite Ace", "--combatant-id", "n1", "--json"),
  ).json!;
  expect(added.added.base.extraActivations).toBe(1);
  expect(added.added.base.activations).toBeUndefined();

  // 2. A fresh fight opens on the PC side.
  expect((await activation()).activeSide).toBe("pc");

  // 3. p1's turn flips to the NPC side.
  expectOk(await enc("activate-unit", "p1"));
  expectOk(await enc("end-turn", "p1"));
  expect((await activation()).activeSide).toBe("npc");

  // 4. n1's first activation: tally 1, still out of `activated`.
  expectOk(await enc("activate-unit", "n1"));
  expectOk(await enc("end-turn", "n1"));
  const afterFirst = await activation();
  expect(afterFirst.activationsUsed.n1 ?? 0).toBe(1);
  expect(afterFirst.activated).not.toContain("n1");
  const show1 = await render();
  expect(show1).toMatch(/n1\s+Elite Ace.*act 1\/2/);
  expect(show1).not.toMatch(/p1\s+Vanguard.*act [0-9]\/[0-9]/);

  // 5. Real alternation: the side flipped to PC (p2 still owed), not straight back to n1.
  expect(afterFirst.activeSide).toBe("pc");

  // 6. p2's turn flips back to the NPC side.
  expectOk(await enc("activate-unit", "p2"));
  expectOk(await enc("end-turn", "p2"));
  expect((await activation()).activeSide).toBe("npc");

  // 7. n1's second activation is legal through the ordinary path; it now enters `activated`.
  expectOk(await enc("activate-unit", "n1"));
  const midSecond = await activation();
  expect(midSecond.turn.phase).toBe("acting");
  expect(midSecond.turn.actor).toBe("n1");
  expectOk(await enc("end-turn", "n1"));
  const afterSecond = await activation();
  expect(afterSecond.activationsUsed.n1 ?? 0).toBe(2);
  expect(afterSecond.activated).toContain("n1");
  expect(await render()).toMatch(/n1\s+Elite Ace.*act 2\/2/);

  // 8. The round is complete: end-round opens round 2 with a fresh tally.
  expectOk(await enc("end-round"));
  const round2 = await activation();
  expect(round2.round).toBe(2);
  expect(round2.activationsUsed.n1 ?? 0).toBe(0);
});
