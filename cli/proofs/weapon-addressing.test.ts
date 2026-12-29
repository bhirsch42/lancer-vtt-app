/**
 * Humane weapon addressing (`weapon-addressing-ergonomics` Phase 2, resolved decision 2). Ported
 * from `cli/scripts/weapon-addressing.sh`.
 *
 * A GM names a weapon for `attack`/`barrage` by its INSTANCE KEY, its compendium id, or a
 * case-insensitive NAME SUBSTRING. An ambiguous or unknown reference is a LOCAL rejection
 * (`cli/src/encounter-view.ts`'s `resolveWeaponRef`) carrying a candidate list, never a silent
 * wrong-weapon fire. The same resolver serves both verbs.
 *
 * The loadout: a stock Everest carries no weapons, so three are spliced onto the attacker with
 * `edit-base --weapon`, keyed `manual:<index>` in splice order:
 *   manual:0, manual:1 — mw_vulture_dmr ("Vulture DMR"), two mounts of one weapon (the ambiguous case)
 *   manual:2           — mw_assault_rifle ("Assault Rifle"), unique by id and by name
 *
 * Which weapon fired is read off the attacker's heat: the Vulture carries Heat 1 (Self) and adds
 * heat on every shot, hit or miss; the Assault Rifle adds none. So "the rifle fired" is "atk's heat
 * stayed 0". The script ran without `LVTT_DICE`, so rolls are random here too; no assertion
 * depends on them.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord, type Lvtt } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "weapon-addr";
const VULTURE = "mw_vulture_dmr";
const RIFLE = "mw_assault_rifle";
const AMBIGUOUS = 'matches 2 weapons on Attacker\'s loadout — which one? candidates: manual:0 (Vulture DMR, manually added), manual:1 (Vulture DMR, manually added)';

let world: ProofWorld;
let gm: Lvtt;

beforeEach(async () => {
  world = await ProofWorld.up({});
  gm = world.gm;
});

afterEach(async () => {
  await world.down();
});

async function enc(...args: string[]) {
  return gm("encounter", ...args, "--encounter", ENC);
}

async function state(): Promise<JsonRecord> {
  return expectOk(await enc("show", "--json")).json!.state;
}

/** Everything a fired attack would change: target HP/structure, attacker heat and attack count, the turn. */
function footprint(s: JsonRecord) {
  return {
    tgt: s.combatants.tgt.current,
    atk: s.combatants.atk.current,
    activation: s.activation,
  };
}

/** A rifle shot landed: the call succeeded, the attacker gained no heat (no Vulture fired). */
function expectRifleFired(r: JsonRecord, attacksSoFar: number) {
  const atk = r.state.combatants.atk.current;
  expect(atk.heat).toBe(0);
  expect(atk.resources.attack_ordinal_this_turn).toBe(attacksSoFar);
}

test("weapon addressing: instance key, compendium id and name substring resolve; ambiguous and unknown refs reject locally over attack and barrage", async () => {
  // A roster pilot + Everest mech, the spawn source.
  const pilot = expectOk(await gm("roster", "create-pilot", "--callsign", "Reaper", "--name", "Jane Doe", "--json")).json!.pilotId;
  expectOk(await gm("roster", "set-level", "--pilot", pilot, "--level", "2"));
  const mech = expectOk(await gm("roster", "create-mech", "--pilot", pilot, "--name", "Big Steve", "--json")).json!.mechId;
  expectOk(await gm("roster", "select-frame", "--pilot", pilot, "--mech", mech, "--frame", "mf_standard_pattern_i_everest"));

  // 1. Deploy attacker + target; arm atk with two Vulture DMRs and one Assault Rifle.
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Attacker", "--combatant-id", "atk"));
  expectOk(await enc("add", "--pilot", pilot, "--mech", "0", "--name", "Target", "--combatant-id", "tgt"));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", VULTURE));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", VULTURE));
  expectOk(await enc("edit-base", "--combatant", "atk", "--weapon", RIFLE));
  expectOk(await enc("place", "--combatant", "atk", "--to", "0,0"));
  expectOk(await enc("place", "--combatant", "tgt", "--to", "1,0"));
  const armed = await state();
  expect(armed.combatants.atk.base.weapons.map((w: JsonRecord) => [w.instanceId, w.id])).toEqual([
    ["manual:0", VULTURE],
    ["manual:1", VULTURE],
    ["manual:2", RIFLE],
  ]);
  expect(armed.combatants.atk.current.heat).toBe(0);

  // 2. Tier 1: the exact instance key fires the rifle, with a duplicate compendium id elsewhere.
  expectRifleFired(expectOk(await enc("attack", "atk", "tgt", "--weapon", "manual:2", "--json")).json!, 1);

  // 3. Tier 2: the exact compendium id, unique on this loadout.
  expectRifleFired(expectOk(await enc("attack", "atk", "tgt", "--weapon", RIFLE, "--json")).json!, 2);

  // 4. Tier 3: a case-insensitive name substring, unique on this loadout.
  expectRifleFired(expectOk(await enc("attack", "atk", "tgt", "--weapon", "rifle", "--json")).json!, 3);

  // 5-7. Ambiguous compendium id, ambiguous name substring, unknown ref: each rejects with the
  // candidate list (or the miss) and fires nothing.
  const beforeRejects = footprint(await state());
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", VULTURE), `attack: "${VULTURE}" ${AMBIGUOUS}`);
  expect(footprint(await state())).toEqual(beforeRejects);
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", "vulture"), `attack: "vulture" ${AMBIGUOUS}`);
  expect(footprint(await state())).toEqual(beforeRejects);
  expectRejected(await enc("attack", "atk", "tgt", "--weapon", "ghost"), `attack: no weapon matching "ghost" on Attacker's loadout`);
  expect(footprint(await state())).toEqual(beforeRejects);

  // 8. Uniformity: barrage uses the same resolver. Start atk's turn (Barrage needs a budget).
  expectOk(await enc("activate-unit", "atk"));
  const turnStart = footprint(await state());
  expect(turnStart.activation.turn.phase).toBe("acting");
  expect(turnStart.activation.turn.budget.spent.actions).toBe(0);

  // An ambiguous ref rejects here too: no Full action charged, nothing fired.
  expectRejected(await enc("barrage", "atk", "--weapon", "vulture", "--target", "tgt"), `barrage: "vulture" ${AMBIGUOUS}`);
  expect(footprint(await state())).toEqual(turnStart);

  // A unique name substring resolves and fires the opener, charging the Full action.
  const barrage = expectOk(
    await enc("barrage", "atk", "--weapon", "rifle", "--mounts", "rifle", "--target", "tgt", "--choice", "brace:tgt=decline", "--json"),
  ).json!;
  expect(barrage.attacker).toBe("atk");

  // 9. Final synced state: the Full action is spent, and no Vulture ever fired.
  const final = await state();
  expect(final.activation.turn.budget.spent.actions).toBe(2);
  expect(final.activation.turn.budget.actionUses.barrage).toBe(1);
  expect(final.combatants.atk.current.heat).toBe(0);
});
