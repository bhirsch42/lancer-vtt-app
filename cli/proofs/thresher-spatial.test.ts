/**
 * The effects-engine SPATIAL ANSWERER (D9) over the `lvtt` command surface. Ported from
 * `cli/scripts/thresher-spatial.sh`.
 *
 * Concussion Missiles carries Knockback 2 (`tg_knockback` val 2, real core data). On a hit the
 * Knockback emits a `forced_move` whose destination the spatial answerer (`@lancer-vtt/space`)
 * computes from live positions: the target is pushed 2 cells directly away from the attacker.
 *
 * Part A: both combatants placed, atk at (0,0), def at (1,0); the hit pushes def to (3,0).
 * Part B: neither combatant placed; the range-enforcement placement wall (`checkAttackRange`)
 * rejects the attack outright, so no forced_move happens and def stays unplaced.
 *
 * Everything runs as the GM (host key), as the script did. Dice verbatim: to-hit d20=10 (a hit,
 * not a crit), damage d6=3, Hull save d20=20 (passes). Part B rejects before any dice draw.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC_MAP = "sp-map";
const ENC_NOMAP = "sp-nomap";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [10, 3, 20] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

test("spatial answerer: placed Knockback pushes the target; unplaced attack is rejected by the placement wall", async () => {
  // The attacker: a level-6 Everest with Drake 2, mounting Concussion Missiles.
  const atk = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", atk, "--level", "6"));
  const amech = expectOk(await gm("roster", "create-mech", "--pilot", atk, "--name", "Hammerfall", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", atk, "--mech", amech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "set-license", "--pilot", atk, "--license", "drake", "--rank", "2"));
  expectOk(
    await gm("roster", "equip", "--pilot", atk, "--mech", amech.mechId, "--loadout", amech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_concussion_missiles"),
  );

  // The defender: a plain Everest.
  const def = expectOk(await gm("roster", "create-pilot", "--callsign", "Mark", "--name", "John Roe", "--json")).json!.pilotId;
  const dmech = expectOk(await gm("roster", "create-mech", "--pilot", def, "--name", "Sunderheart", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", def, "--mech", dmech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // ── Part A: the live map answers the forced_move ──
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", ENC_MAP));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", ENC_MAP));
  expectOk(await gm("encounter", "move", "--combatant", "atk", "--to", "0,0", "--encounter", ENC_MAP));
  expectOk(await gm("encounter", "move", "--combatant", "def", "--to", "1,0", "--encounter", ENC_MAP));

  const hit = expectOk(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC_MAP, "--json")).json!;
  // The script grepped for `"x":3`; the port pins the whole cell.
  expect(hit.state.combatants.def.pos).toEqual({ grid: "square", x: 3, y: 0 });

  // ── Part B: no map, the placement wall rejects the attack ──
  expectOk(await gm("encounter", "add", "--pilot", atk, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk", "--encounter", ENC_NOMAP));
  expectOk(await gm("encounter", "add", "--pilot", def, "--mech", "0", "--name", "Defender", "--combatant-id", "def", "--encounter", ENC_NOMAP));

  const before = expectOk(await gm("encounter", "show", "--encounter", ENC_NOMAP, "--json")).json!.state;
  expectRejected(await gm("encounter", "attack", "atk", "def", "--weapon", "mw_concussion_missiles", "--encounter", ENC_NOMAP), "is not placed on the map (can't measure range)");

  const after = expectOk(await gm("encounter", "show", "--encounter", ENC_NOMAP, "--json")).json!.state;
  expect(after.combatants.def.pos ?? null).toBeNull();
  expect(after.combatants.atk.pos ?? null).toBeNull();
  expect(after.combatants.def.current).toEqual(before.combatants.def.current);
});
