/**
 * MARKERLIGHT (`ms_markerlight`, SSC Swallowtail LL1, Full Tech) fired as a system-granted tech
 * attack over real infra (`system-granted-tech-attacks`). Ported from `cli/scripts/markerlight.sh`.
 *
 * Proves Piece 1 only: on a hit the target takes 2 heat and Lock On, and one undo reverts both
 * (they land in the same batch). Soft-cover denial, the ally-hit crit upgrade and the
 * once-per-window cap are not mechanized.
 *
 * Two encounters, one world:
 *   - ENC1: a Swallowtail-licensed, Markerlight-equipped Everest fires `--weapon ms_markerlight:0
 *     --tech` at a Hornet (+2 heat, Lock On), then undoes it.
 *   - ENC2: the same carrier shape fires an ordinary rifle attack at a fresh Hornet; the
 *     `AttackMatch.actionId` guard means it must NOT also apply Markerlight's 2 heat.
 *
 * The target is a different-side, non-Biological NPC: a second pilot mech is same-side ("pc") and
 * hits the willing-ally tech-attack wall; a Biological NPC is tech-immune.
 *
 * `set-license` takes the license NAME (`swallowtail`), and the pilot needs level 1 for the budget.
 * `ms_markerlight` is pack content, so the core-rulebook sidecar is staged before boot.
 *
 * Dice, verbatim from the script: ENC1's tech-attack d20 (20, no damage roll), then ENC2's rifle
 * to-hit d20 (20) and its damage draws, plus padding.
 *
 * Everything runs as the GM (host key), as the script did.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { NPC_PACK_FIXTURE, PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC1 = "ml1";
const ENC2 = "ml2";

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  // The script copied the NPC pack into a temp dir passed as `--packs`; staging it in the world's
  // packs folder is the same pack on the CLI's default `--packs` path.
  world = await ProofWorld.up({ dice: [20, 20, 1, 1, 1, 1, 1], coreRulebookSidecar: true, packs: [NPC_PACK_FIXTURE] });
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

function room(id: string) {
  return (...args: string[]) => gm("encounter", ...args, "--encounter", id);
}

async function stateOf(id: string): Promise<JsonRecord> {
  return expectOk(await room(id)("show", "--json")).json!.state;
}

function heat(state: JsonRecord, id: string): number {
  return state.combatants[id].current.heat ?? 0;
}

function hasLockOn(state: JsonRecord, id: string): boolean {
  return (state.combatants[id].statuses ?? []).some((s: { name: string }) => s?.name === "Lock On");
}

/** A Swallowtail-licensed, Markerlight + rifle-equipped Everest pilot. */
async function buildAtk(suffix: string): Promise<string> {
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", `Spotter${suffix}`, "--name", `Spotter Pilot ${suffix}`, "--json")).json!.pilotId;
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", `Loupe${suffix}`, "--json")).json!;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "1"));
  expectOk(await gm("roster", "set-license", "--pilot", pilot, "--license", "swallowtail", "--rank", "1"));
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech.mechId, "--frame", "mf_standard_pattern_i_everest"));
  expectOk(await gm("roster", "equip-system", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--system", "ms_markerlight"));
  expectOk(await gm("roster", "equip", "--pilot", pilot, "--mech", mech.mechId, "--loadout", mech.loadoutId, "--mount", "0", "--slot", "0", "--weapon", "mw_assault_rifle"));
  return pilot;
}

async function deploy(enc: string, pilot: string, n: string) {
  const r = room(enc);
  expectOk(await r("add", "--pilot", pilot, "--mech", "0", "--name", `ATK${n}`, "--combatant-id", "atk"));
  expectOk(await r("add", "--npc", "hornet", "--tier", "1", "--name", `TARGET${n}`, "--combatant-id", "target"));
  expectOk(await r("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await r("place", "--combatant", "target", "--to", "5,0"));
}

test("markerlight: the Full Tech tech attack lands 2 heat + Lock On, one undo reverts both, and an ordinary attack by the carrier adds no heat", async () => {
  // ENC1 — ATK1 at (0,0), a tier-1 Hornet at (5,0): within Sensors 10, clear LoS.
  const ap1 = await buildAtk("1");
  await deploy(ENC1, ap1, "1");
  const enc1 = room(ENC1);
  const heat0 = heat(await stateOf(ENC1), "target");

  // 0. Discovery (`cli-tech-attack-weapon-discovery`): `show` lists the composite id, and a
  //    wrong `--tech --weapon` (the bare system id, or a loadout rifle) is rejected locally with
  //    the ids that ARE legal — before any dice are drawn.
  expect(expectOk(await enc1("show")).stdout).toContain("tech attacks: ms_markerlight:0 (full tech)");
  expectOk(await enc1("activate-unit", "atk"));
  expectRejected(await enc1("attack", "atk", "target", "--weapon", "ms_markerlight", "--tech"), "tech-attack ids for ATK1: act_invade, ms_markerlight:0");
  expectRejected(await enc1("attack", "atk", "target", "--weapon", "mw_assault_rifle", "--tech"), "is not a tech attack — tech-attack ids for ATK1: act_invade, ms_markerlight:0");

  // 1. Fire the composite action id over the real bar row, as a tech attack.
  expectOk(await enc1("attack", "atk", "target", "--weapon", "ms_markerlight:0", "--tech"));
  const hit = await stateOf(ENC1);
  expect(heat(hit, "target")).toBe(heat0 + 2);
  expect(hasLockOn(hit, "target")).toBe(true);

  // 2. One undo reverts heat AND Lock On together.
  expectOk(await enc1("undo"));
  const undone = await stateOf(ENC1);
  expect(heat(undone, "target")).toBe(heat0);
  expect(hasLockOn(undone, "target")).toBe(false);

  // ENC2 — the over-grant negative: an ordinary rifle attack by an equipped carrier adds no heat.
  const ap2 = await buildAtk("2");
  await deploy(ENC2, ap2, "2");
  const enc2 = room(ENC2);
  const heat3 = heat(await stateOf(ENC2), "target");
  expect(heat3).toBe(0);
  expectOk(await enc2("activate-unit", "atk"));
  const rifle = expectOk(await enc2("attack", "atk", "target", "--weapon", "mw_assault_rifle", "--json")).json!;
  // Not in the script: the rifle must actually hit, or the no-heat check below is vacuous.
  expect(rifle.hit).toBe(true);
  expect(heat(await stateOf(ENC2), "target")).toBe(heat3);
});
