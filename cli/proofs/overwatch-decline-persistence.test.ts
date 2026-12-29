/**
 * A DECLINED OVERWATCH HOLDS for the rest of the mover's turn, per watcher (`overwatch-mid-move`
 * 1.3, developer ruling Q2 = (ii), 2026-09-24), driven through the real `lvtt encounter move` verb
 * from three identities. Ported from `cli/scripts/overwatch-decline-persistence.sh`.
 *
 * The table is game night 2026-09-23: Brin drives Little Red Bus (Shotgun Threat 3 + Charged Blade
 * Threat 1); the GM runs a Ronin (Threat-2 sword) and a Goliath (Threat-3 shotgun) that is GM-owned
 * but GRANTED to Kit's slot. Ronin at (10,0), Goliath at (10,5): every cell on row y=2 between x=8
 * and x=12 is 2 from the Ronin and 3 from the Goliath, so every move Little Red Bus starts there
 * starts inside BOTH threats (RAW trigger, Core "Overwatch").
 *
 * Each move is declared by Brin and each prompt declined by its decider (the Ronin's by the GM, the
 * Goliath's by Kit), re-submitting the move with the accumulated `--choice` answers, exactly what
 * their clients send. Drag 1 to (9,2) has Brin re-drag while it is held on the Goliath; drags 2 and 3
 * to (11,2) and (12,2) must raise nothing. After a full round, the next turn's first drag asks both.
 *
 * Since game night's CLI settle fix, a move held on a reaction another slot decides exits 4 with
 * `{ ok:false, paused:true }` and no prompt (the prompt went to the decider). The script predates
 * that and expected exit 0 there; this port asserts the paused record, then re-submits as the GM,
 * whose socket is copied on every prompt, to read which watcher holds it.
 *
 * The second test tells end-turn from end-round apart, which a one-turn-per-round mover can't: an
 * ELITE-style NPC (`extraActivations: 1`, two turns a round) declined on its first turn is asked
 * again on its second turn of the SAME round. A decline that lasted until end-round would stay
 * silent there.
 *
 * No dice are drawn: every prompt is declined.
 */
import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { EXIT } from "../src/report";
import { PROOF_TIMEOUT_MS, ProofWorld, expectOk, type LvttResult } from "./harness";

setDefaultTimeout(PROOF_TIMEOUT_MS);

const ENC = "owdecline";
const RONIN_P = "move_checkpoint:overwatch:ronin";
const GOLIATH_P = "move_checkpoint:overwatch:goliath";

let world: ProofWorld;

beforeEach(async () => {
  world = await ProofWorld.up({ dice: [], playerSlots: ["brin", "kit"], worldName: "Overwatch Decline Proof World" });
});

afterEach(async () => {
  await world.down();
});

/** Who issues a call: the GM's host key alone, or the host key plus `--as <slot>` (the script's mix). */
type Who = "gm" | "brin" | "kit";
const run = (who: Who, ...args: string[]) => (who === "gm" ? world.gm(...args) : world.gm(...args, "--as", who));

type Weapon = Record<string, unknown>;
const weapon = (w: { id: string; name: string; sides: number; type: string; range: { kind: string; val: number }[] }): Weapon => ({
  id: w.id,
  name: w.name,
  damage: { count: 1, sides: w.sides, bonus: 0, type: w.type },
  ap: false,
  overkill: false,
  reliable: 0,
  range: w.range,
});
const THREAT = (val: number) => ({ kind: "threat", val });
const RANGE_5 = { kind: "range", val: 5 };
const SHOTGUN = weapon({ id: "shotgun", name: "Shotgun", sides: 6, type: "kinetic", range: [RANGE_5, THREAT(3)] });
const BLADE = weapon({ id: "charged_blade", name: "Charged Blade", sides: 3, type: "energy", range: [THREAT(1)] });
const SWORD = weapon({ id: "sword", name: "Carbon Fiber Sword", sides: 6, type: "kinetic", range: [THREAT(2)] });
const DRUM = weapon({ id: "drum_shotgun", name: "Drum Shotgun", sides: 6, type: "kinetic", range: [RANGE_5, THREAT(3)] });

type Unit = { id: string; name: string; side: string; x: number; y: number; weapons: Weapon[]; slot?: string; extraActivations?: number };

function addUnit({ id, name, side, x, y, weapons, slot, extraActivations }: Unit): string {
  const combatant = {
    id,
    kind: "mech",
    name,
    pos: { grid: "square", x, y },
    base: { maxHp: 30, maxHeat: 6, armor: 0, evasion: 5, edef: 8, speed: 6, size: 1, attackBonus: 0, saveTarget: 11, allegiance: side, weapons, ...(extraActivations ? { extraActivations } : {}) },
    current: { hp: 30, heat: 0 },
    statuses: [],
    ...(slot ? { controllerSlotId: slot } : {}),
  };
  return JSON.stringify({ op: "command", id: `add-${id}`, command: { type: "add_combatant", combatant } });
}

async function state(): Promise<Record<string, any>> {
  return expectOk(await world.gm("encounter", "show", "--encounter", ENC, "--json")).json!.state;
}

async function lrbPos(): Promise<unknown> {
  return (await state()).combatants.lrb.pos;
}

async function seed(): Promise<void> {
  const stdin = [
    addUnit({ id: "lrb", name: "Little Red Bus", side: "pc", x: 8, y: 2, weapons: [SHOTGUN, BLADE], slot: "brin" }),
    addUnit({ id: "ronin", name: "Ronin", side: "npc", x: 10, y: 0, weapons: [SWORD] }),
    addUnit({ id: "goliath", name: "Goliath", side: "npc", x: 10, y: 5, weapons: [DRUM] }),
    JSON.stringify({ op: "close", id: "close" }),
  ].join("\n");
  expectOk(await world.binary({ LVTT_HOST_KEY: "gm" })(["encounter", "drive", "--encounter", ENC], { stdin }));
  expectOk(await world.gm("encounter", "grant", "goliath", "--slot", "kit", "--control-only", "--encounter", ENC));
  expectOk(await world.gm("encounter", "activate-unit", "lrb", "--encounter", ENC));
  const s = await state();
  expect(s.combatants.lrb.pos).toEqual({ grid: "square", x: 8, y: 2 });
  expect(s.combatants.goliath.controllerSlotId ?? null).toBeNull();
}

type Halt = "moved" | "ronin" | "goliath";

/** Every prompt text seen this test, for the "names what reaches" check. */
let promptsSeen: string[] = [];

function haltOn(r: LvttResult): Halt {
  const promptId = r.json!.needsDecision.promptId;
  promptsSeen.push(r.json!.needsDecision.prompt);
  if (promptId === RONIN_P) return "ronin";
  if (promptId === GOLIATH_P) return "goliath";
  throw new Error(`halted on an unexpected prompt: ${r.stdout}`);
}

/** One `move`; says which watcher it halted on, or "moved" (and then the token is at the target). */
async function moveOnce(to: [number, number], who: Who, choices: string[]): Promise<Halt> {
  const r = await run(who, "encounter", "move", "--combatant", "lrb", "--to", to.join(","), ...choices, "--encounter", ENC, "--json");
  if (r.exitCode === EXIT.ok) {
    expect(await lrbPos(), `move to ${to} exited 0`).toEqual({ grid: "square", x: to[0], y: to[1] });
    return "moved";
  }
  expect(r.exitCode, `move to ${to} as ${who}: ${r.stdout}\n${r.stderr}`).toBe(EXIT.needsDecision);
  if (r.json!.needsDecision !== undefined) return haltOn(r);
  // Held on a reaction another slot decides: the caller gets only the paused notice, nothing
  // applied. Re-submit the identical move as the GM, whose socket is copied on every prompt.
  expect(r.json).toMatchObject({ ok: false, paused: true, combatant: "lrb" });
  expect(await lrbPos()).not.toEqual({ grid: "square", x: to[0], y: to[1] });
  expect(who, "the GM is sent every prompt, so it is never merely paused").not.toBe("gm");
  return moveOnce(to, "gm", choices);
}

/** One drag: Brin declares, each prompt is declined by its own decider. Returns prompt counts. */
async function drag(to: [number, number], redrag: boolean): Promise<{ ronin: number; goliath: number }> {
  let ronin = 0;
  let goliath = 0;
  let choices: string[] = [];
  let who = await moveOnce(to, "brin", []);
  for (let i = 0; i < 8 && who !== "moved"; i++) {
    if (who === "ronin") {
      ronin++;
      choices = [...choices, "--choice", `${RONIN_P}=decline`];
      who = await moveOnce(to, "gm", choices);
    } else {
      goliath++;
      if (redrag) {
        // Brin re-drags the same move before Kit answers (the game-night re-declare).
        redrag = false;
        choices = [];
        who = await moveOnce(to, "brin", []);
      } else {
        choices = [...choices, "--choice", `${GOLIATH_P}=decline`];
        who = await moveOnce(to, "kit", choices);
      }
    }
  }
  expect(who, `drag to ${to} never committed`).toBe("moved");
  return { ronin, goliath };
}

test("a declined Overwatch is not re-asked for the rest of the mover's turn, and is asked again next turn", async () => {
  promptsSeen = [];
  await seed();

  // Drag 1: Ronin asked once and declined; the Goliath asked, re-raised by Brin's re-drag (a
  // replacement of its unanswered offer, not a re-ask after a decline), then declined.
  expect(await drag([9, 2], true)).toEqual({ ronin: 1, goliath: 2 });

  // The prompts name the distance and the weapon that reaches (3.1).
  const seen = promptsSeen.join("\n");
  expect(seen).toContain("Ronin may fire Overwatch at Little Red Bus (2 away; Carbon Fiber Sword, Threat 2) before it moves");
  expect(seen).toContain("Goliath may fire Overwatch at Little Red Bus (3 away; Drum Shotgun, Threat 3) before it moves");

  // Drags 2 and 3 start inside both threats again, but both watchers have declined this turn.
  expect(await drag([11, 2], false)).toEqual({ ronin: 0, goliath: 0 });
  expect(await drag([12, 2], false)).toEqual({ ronin: 0, goliath: 0 });

  // No decline spent the 1/round Overwatch cap. The ledger must be there for its absence to count.
  const { reactionUses } = (await state()).activation;
  expect(reactionUses).toEqual(expect.any(Object));
  expect(JSON.stringify(reactionUses)).not.toContain("overwatch");

  // End the turn, finish the round, start Little Red Bus's next turn: both are asked again.
  for (const args of [
    ["end-turn", "lrb"],
    ["activate-unit", "ronin"],
    ["end-turn", "ronin"],
    ["activate-unit", "goliath"],
    ["end-turn", "goliath"],
    ["end-round"],
    ["activate-unit", "lrb"],
  ]) {
    expectOk(await world.gm("encounter", ...args, "--encounter", ENC));
  }
  expect(await drag([11, 2], false)).toEqual({ ronin: 1, goliath: 1 });
});

test("a decline ends with the mover's turn, not the round: a two-activation mover is asked again on its second turn", async () => {
  const LRB_P = "move_checkpoint:overwatch:lrb";
  // Little Red Bus (GM-decided: no slot) watches with a Threat-3 Shotgun from (8,2). The Hunter, a
  // two-activation NPC, starts 3 away at (11,2), so every move from there starts inside the threat.
  const stdin = [
    addUnit({ id: "lrb", name: "Little Red Bus", side: "pc", x: 8, y: 2, weapons: [SHOTGUN] }),
    addUnit({ id: "hunter", name: "Hunter", side: "npc", x: 11, y: 2, weapons: [SWORD], extraActivations: 1 }),
    JSON.stringify({ op: "close", id: "close" }),
  ].join("\n");
  expectOk(await world.binary({ LVTT_HOST_KEY: "gm" })(["encounter", "drive", "--encounter", ENC], { stdin }));

  const pos = async (): Promise<unknown> => (await state()).combatants.hunter.pos;
  /** One Hunter drag by the GM, declining every Overwatch offer; returns how many were raised. */
  async function hunterDrag(to: [number, number]): Promise<number> {
    let offers = 0;
    const choices: string[] = [];
    for (let i = 0; i < 4; i++) {
      const r = await world.gm("encounter", "move", "--combatant", "hunter", "--to", to.join(","), ...choices, "--encounter", ENC, "--json");
      if (r.exitCode === EXIT.ok) {
        expect(await pos()).toEqual({ grid: "square", x: to[0], y: to[1] });
        return offers;
      }
      expect(r.exitCode, `${r.stdout}\n${r.stderr}`).toBe(EXIT.needsDecision);
      expect(r.json!.needsDecision.promptId).toBe(LRB_P);
      offers++;
      choices.push("--choice", `${LRB_P}=decline`);
    }
    throw new Error(`drag to ${to} never committed`);
  }

  // The fight opens on the PC side; Little Red Bus takes its turn, handing the round to the NPCs.
  expectOk(await world.gm("encounter", "activate-unit", "lrb", "--encounter", ENC));
  expectOk(await world.gm("encounter", "end-turn", "lrb", "--encounter", ENC));

  // Hunter's first turn: asked once, declined; a second move from inside the threat raises nothing.
  expectOk(await world.gm("encounter", "activate-unit", "hunter", "--encounter", ENC));
  expect(await hunterDrag([11, 3])).toBe(1);
  expect(await hunterDrag([11, 2])).toBe(0);
  expectOk(await world.gm("encounter", "end-turn", "hunter", "--encounter", ENC));

  // Same round, Hunter's second activation: the decline ended with its first turn, so it is asked again.
  const mid = (await state()).activation;
  expect(mid.round).toBe(1);
  expect(mid.activationsUsed.hunter).toBe(1);
  expectOk(await world.gm("encounter", "activate-unit", "hunter", "--encounter", ENC));
  expect((await state()).activation.round).toBe(1);
  expect(await hunterDrag([11, 3])).toBe(1);
});
