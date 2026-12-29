/**
 * TYPE-3 PROJECTED SHIELD (core `ms_type_3_projected_shield`, GMS) over the `lvtt` command surface:
 * the `attacker_is`/`target_is` identity predicates and the `source_next_turn_start` expiry.
 * Ported from `cli/scripts/type3.sh` (reactive-defenses-content Phase 3 acceptance).
 *
 * RAW, Protocol "Project Shield": "Nominate a character within line of sight: all ranged or melee
 * attacks that they make against you or that you make against them gain +2 Difficulty until the
 * start of your next turn." Modeled as a `partner`-carrying "Projected Shield" status on the
 * NOMINEE (`partner` = the Protocol user, `decisions/0054`), whose two condition-gated modifiers
 * cover both directions of the pair:
 *
 *   PU's own turn starts, THEN PU nominates N (a Protocol fires during the already-started
 *   activation; planting it before PU's first `activate_unit` would let that very activation look
 *   like "PU's next turn" and expire it) → PU's attack on N gets +2 Difficulty (target side) →
 *   N's attack on PU gets +2 Difficulty (attacker side) → a third party attacking N is unaffected →
 *   PU's NEXT turn starts and the marker is gone.
 *
 * Round alternation (`decisions/0034` R5) is per activation: the lone NPC (foe) takes a no-op turn
 * between PU and N, and round 2 opens on the NPC side again before PU can re-activate.
 *
 * The Difficulty claims are asserted on the typed `to_hit` step of each attack's resolution in the
 * game feed (`chat tail --json`), and on the rendered TO HIT line the script grepped.
 *
 * Dice: every attack misses outright (d20 1 vs Evasion 8, bonus 0), so no reaction window opens. A
 * +2 Difficulty attack draws the d20 plus 2 Difficulty d6; a plain one draws only the d20:
 * [1,3,2] (PU→N) + [1,3,2] (N→PU) + [1] (E→N). The stream throws when exhausted, so a Difficulty
 * die drawn or skipped out of turn fails a later call too.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "t3";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The system is content (`packs/core-rulebook`), so the sidecar is staged; that also stages the
  // NPC pack the bystander `foe` is built from.
  world = await ProofWorld.up({ dice: [1, 3, 2, 1, 3, 2, 1], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

type Status = { name: string; partner?: string; source?: string; expiry?: unknown };

async function shield(who: string): Promise<Status | undefined> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  return (state.combatants[who].statuses as Status[]).find((s) => s.name === "Projected Shield");
}

/** An Everest with an Assault Rifle on mount 0. */
async function buildMech(callsign: string, name: string, mechName: string) {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", name, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", mechName, "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  return { pilotId: pilot.pilotId as string, mechId: mech.mechId as string, loadoutId: mech.loadoutId as string };
}

type ToHit = {
  attacker: string;
  target: string;
  d20: number;
  statusAccuracy: { intent: number; attacker: number; target: number };
  accuracyContributions?: { name: string; carrier: string; side: string; value: number }[];
  result: string;
};

/**
 * Fire one attack and return its render plus the `to_hit` step of the attack resolution it
 * appended to the game feed (the newest attack resolution by this attacker).
 */
async function attack(attacker: string, target: string): Promise<{ out: string; toHit: ToHit }> {
  const out = expectOk(await enc("attack", attacker, target, "--weapon", "mw_assault_rifle")).stdout;
  const feed = expectOk(await gm("chat", "tail", "--json")).json!.feed as any[];
  const attacks = feed.filter((e) => e.event === "resolution" && e.resolution?.kind === "attack" && e.resolution.about?.actor === attacker);
  const steps = attacks.at(-1)?.resolution.steps as any[] | undefined;
  const toHit = steps?.find((s) => s.op === "to_hit") as ToHit | undefined;
  expect(toHit, `no to_hit step for ${attacker}'s attack in the feed`).toBeDefined();
  expect(toHit!.attacker).toBe(attacker);
  expect(toHit!.target).toBe(target);
  // The scripted d20 is 1: a miss outright, so no reaction window opens.
  expect(toHit!.d20).toBe(1);
  expect(toHit!.result).toBe("miss");
  return { out, toHit: toHit! };
}

/** The rendered TO HIT block (the script grepped the whole attack output for "Difficulty"). */
function difficultyRendered(out: string): boolean {
  return out.includes("Difficulty");
}

test("type3: Projected Shield puts +2 Difficulty on both directions of the pair, not on third parties, and expires at PU's next turn start", async () => {
  const pu = await buildMech("ProtocolUser", "Protocol User", "Herald");
  // The system must be genuinely equipped (granted-action-carrier-ownership).
  expectOk(await gm("roster", "equip-system", "--pilot", pu.pilotId, "--mech", pu.mechId, "--loadout", pu.loadoutId, "--system", "ms_type_3_projected_shield"));
  const n = await buildMech("Nominee", "Nominee", "Rival");
  const e = await buildMech("Bystander", "Bystander", "Onlooker");

  // 1. Deploy PU, N, E and the NPC bystander, within weapon range.
  expectOk(await enc("add", "--pilot", pu.pilotId, "--mech", "0", "--name", "ProtocolUser", "--combatant-id", "pu"));
  expectOk(await enc("add", "--pilot", n.pilotId, "--mech", "0", "--name", "Nominee", "--combatant-id", "n"));
  expectOk(await enc("add", "--pilot", e.pilotId, "--mech", "0", "--name", "Bystander", "--combatant-id", "e"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("move", "--combatant", "pu", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "n", "--to", "3,0"));
  expectOk(await enc("move", "--combatant", "e", "--to", "6,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "9,9"));
  expect(await shield("n")).toBeUndefined();

  // 2. PU's own turn starts, THEN PU nominates N.
  expectOk(await enc("activate-unit", "pu"));
  expectOk(await enc("activate", "pu", "ms_type_3_projected_shield", "--target", "n"));
  const marker = await shield("n");
  expect(marker).toBeDefined();
  expect(marker!.partner).toBe("pu");
  expect(marker!.expiry).toEqual({ kind: "turn", edge: "start", who: "source" });

  // 3. PU's own attack against N gets +2 Difficulty from the target side, the same turn.
  const puShot = await attack("pu", "n");
  expect(puShot.toHit.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: -2 });
  expect(puShot.toHit.accuracyContributions).toEqual([{ name: "Projected Shield", carrier: "n", side: "target", value: -2 }]);
  expect(difficultyRendered(puShot.out)).toBe(true);
  expectOk(await enc("end-turn", "pu"));

  // 3b. R5 alternates per activation: the NPC takes a no-op turn before any further PC acts.
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));

  // 4. N's own attack against PU also gets +2 Difficulty, from the attacker side: the marker is
  // still held until PU's next turn start.
  expectOk(await enc("activate-unit", "n"));
  expect(await shield("n")).toBeDefined();
  const nShot = await attack("n", "pu");
  expect(nShot.toHit.statusAccuracy).toEqual({ intent: 0, attacker: -2, target: 0 });
  expect(nShot.toHit.accuracyContributions).toEqual([{ name: "Projected Shield", carrier: "n", side: "attacker", value: -2 }]);
  expect(difficultyRendered(nShot.out)).toBe(true);
  expectOk(await enc("end-turn", "n"));

  // 5. A third party attacking N is unaffected: neither identity predicate matches.
  expectOk(await enc("activate-unit", "e"));
  const eShot = await attack("e", "n");
  expect(eShot.toHit.statusAccuracy).toEqual({ intent: 0, attacker: 0, target: 0 });
  // The feed omits `accuracyContributions` when nothing contributes.
  expect(eShot.toHit.accuracyContributions ?? []).toEqual([]);
  expect(difficultyRendered(eShot.out)).toBe(false);
  expectOk(await enc("end-turn", "e"));
  expect(await shield("n")).toBeDefined();

  // 6. End the round; round 2 opens on the NPC side (e acted last), so foe goes first again.
  expectOk(await enc("end-round"));
  expectOk(await enc("activate-unit", "foe"));
  expectOk(await enc("end-turn", "foe"));
  // Neither the round boundary nor another unit's turn expires it.
  expect(await shield("n")).toBeDefined();

  // 7. PU's next turn STARTS: the duration bus expires `source_next_turn_start`.
  expectOk(await enc("activate-unit", "pu"));
  expect(await shield("n")).toBeUndefined();
});
