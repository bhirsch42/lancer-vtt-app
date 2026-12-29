/**
 * FLIGHT-LITE over the `lvtt` command surface (`projects/teleport-and-flight-lite.md`, Lancer Core
 * p.63 FLIGHT, resolved decisions 7-11). Ported from `cli/scripts/flight-lite.sh`.
 *
 * `Flying` is a runtime status granted by the generic `status add`. For a Flying mover every
 * occupant and solid-terrain cell is pass-over (still endpoint-blocked), edge walls are ignored,
 * difficult terrain costs a flat 1 per cell (a labelled non-RAW inference, resolved decision 9),
 * and Prone is blocked at `status_add` emission by the immunity scope (`decisions/0060`).
 * Engagement still stops a flyer (resolved decision 10).
 *
 * Overlay reach inheriting the exemptions has no CLI surface; it is covered by
 * `packages/domain/src/encounter/flight.test.ts`.
 *
 * The world seeds the core-rulebook sidecar, which carries Power Knuckles' on-crit save -> Prone
 * rider. The bash script did not, so after `sidecar-runtime-loading` moved the rider out of the
 * engine its section 5 attack fired no save and "not Prone" held vacuously.
 *
 * Everything runs as the GM (host key), as the script did. Movement draws no dice; the final Power
 * Knuckles attack draws to-hit d20=18 (+6 grit = 24, a crit), crit damage 2x1d3 -> 3,1, and the
 * on-crit Hull save d20=1 (11 < 16, a fail that would land Prone).
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "fl";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [18, 3, 1, 1], packs: [NPC_PACK_FIXTURE], coreRulebookSidecar: true });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** The flyer's position and statuses, plus the acting turn's actor, remaining move and the actor's Speed. */
async function flyer(): Promise<{ pos: unknown; statuses: string[]; actor?: string; move?: number; speed?: number }> {
  const state = expectOk(await enc("show", "--json")).json!.state;
  const c = state.combatants.flyer;
  const turn = state.activation.turn;
  return {
    pos: c.pos,
    statuses: (c.statuses ?? []).map((s: { name: string }) => s.name),
    actor: turn.phase === "acting" ? turn.actor : undefined,
    move: turn.phase === "acting" ? turn.budget.move : undefined,
    speed: turn.phase === "acting" ? state.combatants[turn.actor]?.base.speed : undefined,
  };
}

const at = (x: number, y: number) => ({ grid: "square", x, y });

test("flight-lite: pass-over solid + walls, flat difficult cost, can't end on occupied, engagement still stops, Prone-immune", async () => {
  // The flyer: a level-0 Everest (Size 1, Speed 4), granted Flying by the generic status verb.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Icarus", "--name", "Jamie Wing", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot.pilotId, "--level", "0"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Flyer", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Flyer", "--combatant-id", "flyer"));
  expectOk(await enc("place", "--combatant", "flyer", "--to", "0,0"));
  expectOk(await enc("status", "add", "--combatant", "flyer", "--status", "Flying"));

  // 1. Solid terrain at (2,0) plus edge walls sealing x=1|2 across y -6..6: a walker has no route.
  expectOk(await enc("terrain", "set", "--cell", "2,0", "--solid"));
  for (let y = -6; y <= 6; y++) {
    expectOk(await enc("edge", "set", "--a", `1,${y}`, "--b", `2,${y}`, "--solid"));
  }
  expectOk(await enc("activate-unit", "flyer"));
  expectOk(await enc("move", "--combatant", "flyer", "--to", "4,0"));
  expect((await flyer()).pos).toEqual(at(4, 0));

  // 2. Four cells of moveCost-3 difficult terrain cost the flyer a flat 4, not 12.
  for (const x of [5, 6, 7, 8]) {
    expectOk(await enc("terrain", "set", "--cell", `${x},0`, "--difficult", "3"));
  }
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectOk(await enc("move", "--combatant", "flyer", "--to", "8,0"));
  const afterDifficult = await flyer();
  expect(afterDifficult.pos).toEqual(at(8, 0));
  expect(afterDifficult).toMatchObject({ actor: "flyer", move: 0, speed: 4 });

  // 3. A hostile at (12,0): the flyer still can't END its move on an occupied cell.
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--name", "Blocker", "--combatant-id", "blocker"));
  expectOk(await enc("place", "--combatant", "blocker", "--to", "12,0"));
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectRejected(await enc("move", "--combatant", "flyer", "--to", "12,0"), "cannot reach 12,0");
  const afterReject = await flyer();
  expect(afterReject.pos).toEqual(at(8, 0));
  expect(afterReject).toMatchObject({ actor: "flyer", move: 4, speed: 4 });

  // 4. Entering Blocker's engagement ring at (11,0) stops the flyer and zeroes its budget, as for a walker.
  expectOk(await enc("place", "--combatant", "flyer", "--to", "8,0"));
  expectOk(await enc("set-activation", "--side", "pc", "--activating", "flyer"));
  expectOk(await enc("move", "--combatant", "flyer", "--to", "11,0"));
  const afterEngage = await flyer();
  expect(afterEngage.pos).toEqual(at(11, 0));
  expect(afterEngage).toMatchObject({ actor: "flyer", move: 0, speed: 4 });
  expectOk(await enc("end-turn", "flyer"));
  expectOk(await enc("remove", "--combatant", "blocker"));

  // 5. A level-12 Everest with Power Knuckles crits the flyer; the on-crit Hull save fails, but Prone is blocked.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Smasher", "--name", "Pat Roe", "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", atk.pilotId, "--level", "12"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk.pilotId, "--name", "Knuckler", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk.pilotId, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk.pilotId, "--license", "nelson", "--rank", "3"));
  expectOk(
    await gm("roster", "equip", "--pilot", atk.pilotId, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "1", "--slot", "0", "--weapon", "mw_power_knuckles"),
  );
  expectOk(await enc("add", "--pilot", atk.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("place", "--combatant", "atk", "--to", "10,0"));
  expectOk(await enc("place", "--combatant", "flyer", "--to", "11,0"));
  // The crit and the failed save are the window: without them "no Prone" would hold vacuously.
  const attack = expectOk(await enc("attack", "atk", "flyer", "--weapon", "mw_power_knuckles", "--json")).json!;
  expect(attack.targets).toEqual([{ target: "flyer", outcome: "crit", damage: 4 }]);
  const afterAttack = await flyer();
  expect(afterAttack.statuses).not.toContain("Prone");
  expect(afterAttack.statuses).toContain("Flying");
  expect(attack.warnings ?? []).toContain("Flyer: IMMUNE to Prone — status not applied (RAW p.68).");
});
