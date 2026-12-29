/**
 * MINES over the `lvtt` command surface (`projects/drones-and-mines.md` Phase 2, `decisions/0074`).
 * Ported from `cli/scripts/drones-phase2.sh`.
 *
 *  1. A hidden mine (`add --mine`, no `--owner`) spawns concealed, and a real player socket (Alice,
 *     REST login + `/ws/encounter`) never receives it: her `encounter_welcome` omits the mine id
 *     while still carrying the ordinary combatants (D6).
 *  2. A mine with no `--deployed-by` arms at once (D5 edge).
 *  3. A mine with `--deployed-by` arms at its deployer's own turn end, not a bystander's (D5).
 *  4. Arming never triggers it, and moving between two already-adjacent cells doesn't either.
 *  5. Entering a newly-adjacent cell detonates it: the mine is removed and both the mover and the
 *     already-adjacent ally take the full 8 kinetic (friendly fire, D5/D7).
 *  6. One `encounter undo` restores the mine (concealed again) and both HP values.
 *
 * Everything runs as the GM (host key), as the script did. No dice: every mine is auto-hit.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "mine";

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

async function combatants(): Promise<Record<string, JsonRecord>> {
  return expectOk(await enc("show", "--json")).json!.state.combatants;
}

/** A level-0, unweaponed Everest pilot; returns its pilot id. */
async function mkmech(callsign: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", callsign, "--name", callsign, "--json")).json!;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot.pilotId, "--name", `${callsign}mech`, "--json")).json!;
  expectOk(
    await gm("roster", "select-frame", "--pilot", pilot.pilotId, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"),
  );
  return pilot.pilotId;
}

/** Alice's `/ws/encounter` welcome: the sorted combatant ids her projection carries. */
async function aliceCombatantIds(): Promise<string[]> {
  const http = world.server.replace(/^ws:/, "http:");
  const res = await fetch(`${http}/api/game/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slotId: "alice" }),
  });
  expect(res.ok, `alice: login failed: ${res.ok ? "" : await res.clone().text()}`).toBe(true);
  const { token } = (await res.json()) as { token: string };

  const ws = new WebSocket(`${world.server}/ws/encounter`);
  try {
    return await new Promise<string[]>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("timed out waiting for encounter_welcome")), 5000);
      ws.onopen = () => ws.send(JSON.stringify({ type: "encounter_join", encounterId: ENC, token }));
      ws.onmessage = (ev) => {
        const m = JSON.parse(String(ev.data));
        if (m.type === "encounter_welcome") {
          clearTimeout(timer);
          resolve(Object.keys(m.state.combatants).sort());
        }
      };
    });
  } finally {
    ws.close();
  }
}

test("mine: hidden from players, arm timing, no self/re-trigger, friendly-fire detonation, atomic undo", async () => {
  const dep = await mkmech("Sapper");
  const mover = await mkmech("Mover");
  const ally = await mkmech("Ally");
  const bystander = await mkmech("Bystander");

  expectOk(await gm("game", "define-slot", "--name", "Alice", "--slot-id", "alice"));

  expectOk(await enc("add", "--pilot", dep, "--mech", "0", "--name", "Sapper", "--combatant-id", "deployer"));
  expectOk(await enc("add", "--pilot", mover, "--mech", "0", "--name", "Mover", "--combatant-id", "mover"));
  expectOk(await enc("add", "--pilot", ally, "--mech", "0", "--name", "Ally", "--combatant-id", "ally"));
  expectOk(await enc("add", "--pilot", bystander, "--mech", "0", "--name", "Bystander", "--combatant-id", "bystander"));
  expectOk(await enc("place", "--combatant", "deployer", "--to", "1,1"));
  expectOk(await enc("place", "--combatant", "bystander", "--to", "15,15"));
  expectOk(await enc("place", "--combatant", "mover", "--to", "5,8"));

  // 1. A hidden mine with a deployer spawns concealed and unarmed.
  const mine1 = expectOk(
    await enc("add", "--mine", "Trap", "--radius", "1", "--damage", "8", "--damage-type", "kinetic", "--deployed-by", "deployer", "--combatant-id", "mine1", "--json"),
  ).json!;
  expect(mine1.added.concealed).toBe(true);
  expect(mine1.added.mineProfile.armed).toBe(false);
  expectOk(await enc("place", "--combatant", "mine1", "--to", "8,8"));

  // 1b. Alice's player socket omits the mine but still sees the ordinary combatants.
  const aliceView = await aliceCombatantIds();
  expect(aliceView).not.toContain("mine1");
  expect(aliceView).toContain("deployer");
  expect(aliceView).toContain("mover");
  // The GM's own view has it in full.
  expect((await combatants()).mine1?.concealed).toBe(true);

  // 2. No --deployed-by: armed the instant it's added.
  const mine2 = expectOk(
    await enc("add", "--mine", "Tripwire", "--radius", "1", "--damage", "5", "--damage-type", "kinetic", "--combatant-id", "mine2", "--json"),
  ).json!;
  expect(mine2.added.mineProfile.armed).toBe(true);

  // 3. The ally sits adjacent to mine1 while it's still unarmed.
  expectOk(await enc("place", "--combatant", "ally", "--to", "8,9"));
  const start = await combatants();
  const allyHpStart: number = start.ally!.current.hp;
  const moverHpStart: number = start.mover!.current.hp;

  // A bystander's turn end doesn't arm someone else's mine.
  expectOk(await enc("activate-unit", "bystander"));
  expectOk(await enc("end-turn", "bystander"));
  expect((await combatants()).mine1!.mineProfile.armed).toBe(false);

  // The deployer's own turn end arms it, and arming doesn't hit the adjacent ally.
  expectOk(await enc("activate-unit", "deployer"));
  expectOk(await enc("end-turn", "deployer"));
  const armed = await combatants();
  expect(armed.mine1!.mineProfile.armed).toBe(true);
  const allyHpAfterArm: number = armed.ally!.current.hp;
  expect(allyHpAfterArm).toBe(allyHpStart);

  // 4. Shifting between two already-adjacent cells doesn't re-trigger it.
  expectOk(await enc("activate-unit", "ally"));
  expectOk(await enc("move", "--combatant", "ally", "--to", "9,9"));
  expectOk(await enc("end-turn", "ally"));
  const shifted = await combatants();
  expect(shifted.mine1?.mineProfile.armed).toBe(true);
  expect(shifted.ally!.current.hp).toBe(allyHpAfterArm);

  // 5. The mover enters newly-adjacent (7,8): detonation hits both mover and ally for 8.
  expectOk(await enc("activate-unit", "mover"));
  expectOk(await enc("move", "--combatant", "mover", "--to", "7,8"));
  const hit = await combatants();
  expect(hit.mine1).toBeUndefined();
  expect(hit.mover!.current.hp).toBe(moverHpStart - 8);
  expect(hit.ally!.current.hp).toBe(allyHpAfterArm - 8);

  // 6. One undo restores the concealed mine and both HP values.
  expectOk(await enc("undo"));
  const undone = await combatants();
  expect(undone.mine1?.concealed).toBe(true);
  expect(undone.mover!.current.hp).toBe(moverHpStart);
  expect(undone.ally!.current.hp).toBe(allyHpAfterArm);
});
