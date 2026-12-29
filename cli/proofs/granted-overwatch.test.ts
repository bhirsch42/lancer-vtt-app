/**
 * An Overwatch TAKEN through a control grant spends the unit's reaction and logs as Overwatch, over
 * the real `lvtt` surface from three identities. Game night 2026-09-23 (section 2): players saw the
 * GM's Goliath, granted to Kit's slot, apparently take Overwatch, but the log showed no Overwatch
 * and the round-2 snapshot read `reactionSlot.goliath = 1`, `reactionUses = {}`. The world's record
 * showed no engine-resolved Goliath attack that night (Kit declined both offers; the GM applied
 * damage by hand), and a taken Overwatch logged as a plain "attack" (fixed in f78a3874). This pins
 * the grant path the table used, which had no CLI coverage for reactions.
 *
 * Brin moves Little Red Bus from inside the Goliath's Threat 3; the move is held on Kit's offer.
 * Kit fires the Goliath's Drum Shotgun as Overwatch, Brin's move goes through with the offer taken,
 * and then: the reaction slot is spent, the Overwatch use is on the ledger, the feed line names
 * Overwatch, and a second reaction from the Goliath this round is refused.
 *
 * Dice: d20 15 (hits Evasion 5), 1d6 4 damage.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, expectRejected, type JsonRecord } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "granted-ow";
const GOLIATH_P = "move_checkpoint:overwatch:goliath";

let world: ProofWorld;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [15, 4], playerSlots: ["brin", "kit"], worldName: "Granted Overwatch Proof World" });
});

afterEach(async () => {
  await world.down();
});

const as = (slot: "brin" | "kit", ...args: string[]) => world.gm(...args, "--as", slot);
const enc = (...args: string[]) => [...args, "--encounter", ENC];

const DRUM = {
  id: "drum_shotgun",
  name: "Drum Shotgun",
  damage: { count: 1, sides: 6, bonus: 0, type: "kinetic" },
  ap: false,
  overkill: false,
  reliable: 0,
  range: [{ kind: "range", val: 5 }, { kind: "threat", val: 3 }],
};

function addUnit(u: { id: string; name: string; side: string; x: number; y: number; slot?: string }): string {
  const combatant = {
    id: u.id,
    kind: "mech",
    name: u.name,
    pos: { grid: "square", x: u.x, y: u.y },
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: u.side, weapons: [DRUM] },
    current: { hp: 30, heat: 0 },
    statuses: [],
    ...(u.slot ? { controllerSlotId: u.slot } : {}),
  };
  return JSON.stringify({ op: "command", id: `add-${u.id}`, command: { type: "add_combatant", combatant } });
}

async function state(): Promise<JsonRecord> {
  return expectOk(await world.gm(...enc("encounter", "show", "--json"))).json!.state;
}

test("Kit's granted Goliath takes Overwatch: reaction spent, logged as Overwatch, no second reaction this round", async () => {
  const stdin = [
    addUnit({ id: "lrb", name: "Little Red Bus", side: "pc", x: 8, y: 2, slot: "brin" }),
    addUnit({ id: "goliath", name: "Goliath", side: "npc", x: 10, y: 5 }),
    JSON.stringify({ op: "close", id: "close" }),
  ].join("\n");
  expectOk(await world.binary({ LVTT_HOST_KEY: "gm" })(enc("encounter", "drive"), { stdin }));
  expectOk(await world.gm(...enc("encounter", "grant", "goliath", "--slot", "kit", "--control-only")));
  expectOk(await world.gm(...enc("encounter", "activate-unit", "lrb")));
  const before = await state();
  expect(before.activation.reactionSlot.goliath ?? 1).toBe(1);

  // Brin's move starts 3 from the Goliath: held on Kit's offer, nothing applied.
  const held = await as("brin", ...enc("encounter", "move", "--combatant", "lrb", "--to", "8,1", "--json"));
  expect(held.exitCode, held.stdout + held.stderr).toBe(EXIT.needsDecision);
  expect(held.json).toMatchObject({ ok: false, paused: true, combatant: "lrb" });

  // Kit fires the Goliath's Overwatch from his granted slot.
  expectOk(await as("kit", ...enc("encounter", "attack", "goliath", "lrb", "--overwatch", "--weapon", "drum_shotgun", "--choice", "brace:lrb=decline")));
  const shot = await state();
  expect(shot.combatants.lrb.current.hp).toBe(26);
  expect(shot.combatants.lrb.pos).toEqual({ grid: "square", x: 8, y: 2 });
  expect(shot.activation.reactionSlot.goliath).toBe(0);
  expect(shot.activation.reactionUses.goliath?.overwatch).toBe(1);
  expect(shot.combatants.goliath.controllerSlotId ?? null).toBeNull();

  // Brin re-submits with the offer taken: the move goes through.
  expectOk(await as("brin", ...enc("encounter", "move", "--combatant", "lrb", "--to", "8,1", "--choice", `${GOLIATH_P}=take`)));
  expect((await state()).combatants.lrb.pos).toEqual({ grid: "square", x: 8, y: 1 });

  // The shared feed names it: one Overwatch resolution line, no plain "attack" line for it.
  const feed = expectOk(await world.gm("chat", "tail", "--json")).json!.feed as { kind: string; text: string }[];
  const combat = feed.filter((e) => e.kind === "system" && e.text.startsWith("combat resolution"));
  expect(combat.map((e) => e.text)).toEqual(["combat resolution — overwatch"]);

  // The reaction is spent for the round: a second Overwatch from the Goliath is refused.
  const spent = await state();
  expectRejected(
    await as("kit", ...enc("encounter", "attack", "goliath", "lrb", "--overwatch", "--weapon", "drum_shotgun", "--choice", "brace:lrb=decline")),
    "goliath has no reaction available right now",
  );
  expect(await state()).toEqual(spent);
});
