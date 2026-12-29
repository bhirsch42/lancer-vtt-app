/**
 * **Brace, and Braced wearing off, through a real `EncounterRoom`** (`event-engine-baseline` 2.4).
 * The event-engine walkthrough's second and third cases (the umbrella `projects/event-engine.md`
 * links the page), played on the game-night cast beside `gameNightChain.integration.test.ts`:
 *
 *   1. **Brace.** The Assault's Heavy Assault Rifle (6 kinetic) hits Little Red Bus, which braces.
 *      The damage lands with Resistance (6 → 3), the Bus spends its reaction, and gains Braced.
 *   2. **Braced wears off.** While Braced, the Elite Cataphract's Ram Cannon attack on the Bus carries
 *      Braced's +1 Difficulty (cancelled here by the Ram Cannon's own +1 Accuracy), and the Bus,
 *      Braced with its reaction spent, is offered no second Brace. Braced survives the start of the
 *      Bus's next turn and comes off at its end.
 *
 * These pin today's record (the step lists and the state between turns). The event-engine children
 * make Brace a replacement and Braced's expiry a cleanup trigger; the record must not change unless
 * the workspace ledger (`projects/event-engine/behaviour-changes.md`) says so.
 *
 * The combatants are the production records in `gameNightChain.combatants.fixture.json`, at full HP
 * and with no statuses. The overlay is the shipped core-rulebook sidecar over `SEED_OVERLAY`. Brace
 * is answered on the intent (`choices`), as the CLI's `--choice` does: the Bus's controller slot has
 * no socket here, so an unanswered offer would wait on it.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyEncounter, squareCell, type ActivationState, type Combatant, type ResolvedStep } from "@lancer-vtt/domain";
import { loadOverlay, mergeOverlays, parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterIntent, type EncounterServerMessage } from "@lancer-vtt/shared";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const OVERLAY_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
const BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
const ASSAULT = "wave-assault";
const CATAPHRACT = "boss-prince";
const BRACED = "Braced";

/** The shipped core-rulebook sidecar over `SEED_OVERLAY`, through the same schema gate a world boot uses. */
function shippedOverlay() {
  const entries = readdirSync(OVERLAY_DIR)
    .filter((f) => f.endsWith(".json"))
    .map((f) => {
      const gated = parseOverlayEntry(JSON.parse(readFileSync(join(OVERLAY_DIR, f), "utf8")));
      if (!gated.success) throw new Error(`${f}: ${gated.error}`);
      return gated.data;
    });
  return mergeOverlays(SEED_OVERLAY, loadOverlay(entries));
}

/** The Bus, the Cataphract and the Assault, at full HP with no statuses. */
function cast(): Combatant[] {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "gameNightChain.combatants.fixture.json"), "utf8")) as Record<string, Combatant>;
  const fresh = (c: Combatant, pos: ReturnType<typeof squareCell>): Combatant => ({ ...c, pos, current: { ...c.current, hp: c.base.maxHp, structure: c.base.maxStructure ?? c.current.structure }, statuses: [] });
  return [fresh(raw[BUS]!, squareCell(9, 20)), fresh(raw[CATAPHRACT]!, squareCell(8, 22)), fresh(raw[ASSAULT]!, squareCell(7, 20))];
}

/**
 * Dice, in draw order: the Assault's d20 15 (16 vs Evasion 10, a hit; its rifle is flat 6); the
 * Cataphract's d20 15 (15 vs 10, a hit; the Ram Cannon is flat 5). Braced's +1 Difficulty and the
 * Ram Cannon's +1 Accuracy net to 0, so no accuracy d6 is drawn.
 */
const DICE = [15, 15];

function play() {
  const initial = emptyEncounter("brace", "brace");
  const room = new EncounterRoom({ encounterId: "brace", initial: { ...initial, activation: { ...initial.activation, activeSide: "npc" } }, dice: scriptedDiceSource(DICE), overlay: shippedOverlay() });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  const cmd = (command: Record<string, unknown>) => room.handle(gmId, { type: "encounter_command", seq: 1, command: { actorId: gmId, ...command } as never });
  const intent = (i: EncounterIntent) => room.handle(gmId, { type: "encounter_intent", intent: i });
  const side = (activeSide: ActivationState["activeSide"]) => cmd({ type: "set_activation", activation: { ...room.state.activation, activeSide } });
  const resolutions = () => gm.received.flatMap((m) => (m.type === "encounter_change" && m.resolution !== undefined ? [m.resolution] : []));
  const bus = () => room.state.combatants[BUS]!;
  for (const c of cast()) cmd({ type: "add_combatant", combatant: c });
  return { room, cmd, intent, side, resolutions, bus };
}

describe("Brace: the Assault hits Little Red Bus, which braces", () => {
  const t = play();
  t.cmd({ type: "activate_unit", combatantId: ASSAULT });
  t.intent({ type: "request_attack", attacker: ASSAULT, weapon: "npc:0", accuracy: 0, target: { kind: "unit", id: BUS }, choices: { [`brace:${BUS}`]: "brace" } });
  const rider = t.resolutions().at(-1)!;
  const steps = rider.steps as ResolvedStep[];

  test("the record: the hit, the damage with Resistance, the HP change, then Braced inside the reaction's link bracket", () => {
    expect(steps.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta", "link", "status_add", "link", "resource_delta"]);
    expect(steps[3]).toEqual({ op: "link", cause: "reaction", actor: BUS, feature: { name: "brace", carrier: BUS } });
    expect(steps[5]).toEqual({ op: "link", cause: "resume", actor: ASSAULT });
    expect(steps[1]).toMatchObject({ op: "damage", target: BUS, dtype: "kinetic", preMitigation: 6, armor: 0, resisted: true, final: 3 });
    expect(steps[2]).toEqual({ op: "hp_delta", target: BUS, delta: -3 });
    expect(steps[4]).toMatchObject({ op: "status_add", target: BUS, status: BRACED, expiry: { kind: "turn", edge: "end", who: "target" } });
  });

  test("the Bus took 3, holds Braced, and its reaction is spent", () => {
    expect(t.bus().current.hp).toBe(t.bus().base.maxHp - 3);
    expect(t.bus().statuses.map((s) => s.name)).toContain(BRACED);
    expect(t.room.state.activation.reactionSlot?.[BUS]).toBe(0);
  });
});

describe("Braced wears off: +1 Difficulty against the Bus until the end of its next turn", () => {
  const t = play();
  t.cmd({ type: "activate_unit", combatantId: ASSAULT });
  t.intent({ type: "request_attack", attacker: ASSAULT, weapon: "npc:0", accuracy: 0, target: { kind: "unit", id: BUS }, choices: { [`brace:${BUS}`]: "brace" } });
  t.cmd({ type: "end_turn", combatantId: ASSAULT });
  t.side("npc");
  t.cmd({ type: "activate_unit", combatantId: CATAPHRACT });
  t.intent({ type: "request_attack", attacker: CATAPHRACT, weapon: "npc:0", accuracy: 0, target: { kind: "unit", id: BUS } });
  const cataphractShot = t.resolutions().at(-1)!.steps as ResolvedStep[];
  t.cmd({ type: "end_turn", combatantId: CATAPHRACT });
  t.side("pc");
  t.cmd({ type: "activate_unit", combatantId: BUS });
  const atTurnStart = t.bus().statuses.map((s) => s.name);
  t.cmd({ type: "end_turn", combatantId: BUS });
  const atTurnEnd = t.bus().statuses.map((s) => s.name);

  test("the Cataphract's to-hit carries Braced's +1 Difficulty beside the Ram Cannon's +1 Accuracy", () => {
    const toHit = cataphractShot.find((s) => s.op === "to_hit");
    expect(toHit).toMatchObject({ attacker: CATAPHRACT, target: BUS, d20: 15, total: 15, result: "hit", statusAccuracy: { target: -1, weapon: 1 } });
    expect(toHit).toMatchObject({ accuracyContributions: [{ name: BRACED, carrier: BUS, side: "target", value: -1 }, { name: "npcf_ram_cannon_cataphract", carrier: CATAPHRACT, side: "attacker", value: 1 }] });
  });

  test("the Braced Bus is offered no second Brace: the full 5 lands, with no reaction link", () => {
    expect(cataphractShot.map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta", "resource_delta"]);
    expect(cataphractShot.find((s) => s.op === "damage")).toMatchObject({ resisted: false, final: 5 });
  });

  test("Braced is still on when the Bus's next turn starts", () => {
    expect(atTurnStart).toContain(BRACED);
  });

  test("Braced comes off when that turn ends", () => {
    expect(atTurnEnd).not.toContain(BRACED);
  });
});
