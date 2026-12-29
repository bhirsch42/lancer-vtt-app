/**
 * The two GM-only disclosure commands over the `lvtt` command surface (`decisions/0081`/`0082`).
 * Ported from `cli/scripts/combatant-disclosure.sh`.
 *
 *   `set_disclosure`    (`lvtt encounter disclosure --combatant <ref> --level class|loadout|full`)
 *   `set_hp_disclosure` (`lvtt encounter hp-disclosure --show|--hide`, encounter-level)
 *
 * Proves the command/reducer/undo seam: `Combatant.disclosure` moves freely between levels (no
 * forced monotonic order at the reducer), round-trips through undo/redo, and a bad `--level` is a
 * CLI usage error that never reaches the wire; `EncounterState.showEnemyHp` toggles on and off and
 * undo restores it. The reducer's own enum guard is covered by
 * `packages/domain/src/encounter/setDisclosure.test.ts`.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectExit, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "cd";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state() {
  return expectOk(await enc("show", "--json")).json!.state;
}

test("combatant disclosure: set_disclosure and set_hp_disclosure flip state, undo/redo round-trip, a bad level is a usage error", async () => {
  expectOk(await enc("add", "--object", "Target", "--size", "1", "--armor", "0", "--combatant-id", "target"));

  // loadout, then full: levels move freely.
  const r1 = expectOk(await enc("disclosure", "--combatant", "target", "--level", "loadout", "--json"));
  expect(r1.json!.state.combatants.target.disclosure).toBe("loadout");
  const r2 = expectOk(await enc("disclosure", "--combatant", "target", "--level", "full", "--json"));
  expect(r2.json!.state.combatants.target.disclosure).toBe("full");

  // Undo restores the prior level; redo re-applies.
  expectOk(await enc("undo"));
  expect((await state()).combatants.target.disclosure).toBe("loadout");
  expectOk(await enc("redo"));
  expect((await state()).combatants.target.disclosure).toBe("full");

  // A bad level is rejected client-side as a usage error naming the allowed levels; nothing changes.
  const bad = expectExit(await enc("disclosure", "--combatant", "target", "--level", "omniscient"), EXIT.usage);
  expect(`${bad.stdout}\n${bad.stderr}`.toLowerCase()).toContain("must be one of");
  expect((await state()).combatants.target.disclosure).toBe("full");

  // hp-disclosure: show, hide, and undo restores show.
  const h1 = expectOk(await enc("hp-disclosure", "--show", "--json"));
  expect(h1.json!.state.showEnemyHp).toBe(true);
  const h2 = expectOk(await enc("hp-disclosure", "--hide", "--json"));
  expect(h2.json!.state.showEnemyHp).toBe(false);
  expectOk(await enc("undo"));
  expect((await state()).showEnemyHp).toBe(true);
});
