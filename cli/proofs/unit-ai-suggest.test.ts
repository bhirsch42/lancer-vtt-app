/**
 * The unit-ai advisor's honesty check (`projects/unit-ai.md` 2.2): `lvtt encounter suggest <unit>`
 * prints ranked plans plus the exact `lvtt encounter` verb line(s) that execute each one, and the
 * server's own legality wall accepts those lines verbatim. Ported from `cli/scripts/unit-ai-suggest.sh`.
 *
 * Scenario: `atk` (a PC Everest with a sole Assault Rifle, Range 10, Speed 4) opens 12 cells from
 * `foe` (a tier-1 Assault NPC), beyond the rifle's range, so the top plan has to be a
 * move-then-attack macro-move and both printed verb lines get exercised.
 *
 * The NPC pack sits in a separate folder passed to `add --npc` by `--packs`, as in the script; the
 * world's own `packs/` stays empty. No `LVTT_DICE`: the claim is acceptance, not the attack's outcome.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "unit-ai-suggest";

let world: ProofWorld;
let gm: Lvtt;
let packs: string;

beforeEach(async () => {
  packs = await mkdtemp(join(tmpdir(), "lvtt-unit-ai-packs-"));
  await cp(NPC_PACK_FIXTURE, join(packs, basename(NPC_PACK_FIXTURE)));
  world = await ProofWorld.up();
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
  await rm(packs, { recursive: true, force: true });
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

/** A combatant's cell as the `x,y` key the verbs print. */
async function cell(id: string): Promise<string> {
  const pos = expectOk(await enc("show", "--json")).json!.state.combatants[id].pos;
  return `${pos.x},${pos.y}`;
}

test("suggest: the top plan's printed verbs execute verbatim with zero server rejections", async () => {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", "Steve", "--json")).json!;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy the fight: atk at (0,0), foe at (12,0), beyond Range 10.
  expectOk(await enc("add", "--pilot", pilot.pilotId, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--npc", "assault", "--tier", "1", "--packs", packs, "--name", "Foe", "--combatant-id", "foe"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", "mw_assault_rifle"));
  expectOk(await enc("move", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("move", "--combatant", "foe", "--to", "12,0"));
  expectOk(await enc("activate-unit", "atk"));
  expect(await cell("atk")).toBe("0,0");
  expect(await cell("foe")).toBe("12,0");

  // 2. Ask the advisor for atk's ranked plans.
  const suggest = expectOk(await enc("suggest", "atk", "--json")).json!;
  expect(suggest.actor).toBe("atk");
  const plans = suggest.plans as { verbs: string[] }[];
  expect(plans.length).toBeGreaterThanOrEqual(1);
  const topVerbs = plans[0]!.verbs;
  expect(topVerbs.length).toBeGreaterThanOrEqual(1);
  // Out of range from the start, so the top plan closes the distance and then fires.
  expect(topVerbs.map((v) => v.split(" ")[2])).toEqual(["move", "attack"]);

  // 3. Execute each printed line verbatim (as the GM, as the script's `$line --json` did).
  let executed = 0;
  for (const line of topVerbs) {
    const [bin, ...args] = line.split(/\s+/);
    expect(bin).toBe("lvtt");
    const r = await gm(...args, "--json");
    expectOk(r);
    expect(r.json!.ok).toBe(true);
    executed++;
  }
  expect(executed).toBe(topVerbs.length);

  // 4. atk closed the distance: it stands on the cell the printed move line named.
  const moveLine = topVerbs[0]!.split(/\s+/);
  const destination = moveLine[moveLine.indexOf("--to") + 1]!;
  expect(destination).not.toBe("0,0");
  expect(await cell("atk")).toBe(destination);
});
