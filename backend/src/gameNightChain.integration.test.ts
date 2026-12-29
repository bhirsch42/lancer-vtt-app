/**
 * **The game-night chain, replayed through a real `EncounterRoom`** (`chained-resolution-sequence`
 * 1.1 and 1.4, `decisions/0210`). Game night 2026-09-30: Brin's Little Red Bus hits the Berserker
 * with its Shotgun (barrage shot 1); Aggression picks a random adjacent character (d3 = 1, the Elite
 * Cataphract) and forces a Chain Axe swing; the Cataphract, at 1 HP and 2 structure, takes structure
 * damage, rolls a 1 (Direct Hit) and is destroyed.
 *
 * The four combatants are the production records (`gameNightChain.combatants.fixture.json`, copied
 * from `worktrees/main/world-prod/encounters/landing-zone.json`), put back as they stood before the
 * shot: the Cataphract at 1 HP and 2 structure and not Destroyed, the Berserker with its round cap unspent,
 * the Bus Engaged and Impaired (its recorded accuracy contributions). The overlay is the shipped
 * core-rulebook sidecar over `SEED_OVERLAY`, as a world boots it. The dice are the night's: d20 19,
 * two Difficulty d6s (the log keeps only their effect, a total of 16), Shotgun d6 2, pick d3 1,
 * Chain Axe d20 15, structure d6 1.
 *
 * What it pins: the room's record is the production log line 520 step for step, plus ONE `link`
 * step at the forced attack's boundary; that record is the committed `GAME_NIGHT_CHAIN_LINKED_STEPS`
 * fixture the narrator and director goldens read; and the two prose warnings the link replaces
 * are gone.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { emptyEncounter, squareCell, type Combatant, type LinkStep, type ResolvedStep } from "@lancer-vtt/domain";
import { loadOverlay, mergeOverlays, parseOverlayEntry, scriptedDiceSource, SEED_OVERLAY } from "@lancer-vtt/rules";
import { decode, type EncounterServerMessage } from "@lancer-vtt/shared";
import { GAME_NIGHT_CHAIN_LINKED_STEPS, GAME_NIGHT_CHAIN_LOG_STEPS } from "../../packages/rules/src/encounter/narrate/chain.fixtures";
import { EncounterRoom, type RoomSocket } from "./encounterRoom";

class FakeSocket implements RoomSocket {
  readonly received: EncounterServerMessage[] = [];
  send(data: string): void {
    this.received.push(decode<EncounterServerMessage>(data));
  }
}

const OVERLAY_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
const BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
const NIGHT_DICE = [19, 3, 3, 2, 1, 15, 1];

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

/** The four production combatants, as they stood before the shot. */
function cast(): Combatant[] {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "gameNightChain.combatants.fixture.json"), "utf8")) as Record<string, Combatant>;
  const until = { kind: "until_removed" as const };
  const cata = raw["boss-prince"]!;
  return [
    { ...raw[BUS]!, pos: squareCell(9, 20), statuses: [{ name: "Engaged", expiry: until }, { name: "Impaired", expiry: until }] },
    { ...raw["wave-berserker"]!, pos: squareCell(8, 20), statuses: [{ name: "Engaged", expiry: until }] },
    { ...cata, pos: squareCell(8, 21), current: { ...cata.current, hp: 1, structure: 2 }, statuses: cata.statuses.filter((s) => s.name !== "Destroyed") },
    { ...raw["wave-assault"]!, pos: squareCell(7, 20) },
  ];
}

/** Replay the shot; return the resolution rider the GM's socket received. */
function replayTheChain() {
  const room = new EncounterRoom({ encounterId: "chain", initial: emptyEncounter("chain", "chain"), dice: scriptedDiceSource(NIGHT_DICE), overlay: shippedOverlay() });
  const gm = new FakeSocket();
  const gmId = room.join(gm, "gm");
  for (const c of cast()) room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "add_combatant", actorId: gmId, combatant: c } });
  room.handle(gmId, { type: "encounter_command", seq: 1, command: { type: "activate_unit", actorId: gmId, combatantId: BUS } });
  room.handle(gmId, { type: "encounter_intent", intent: { type: "request_barrage", attacker: BUS, weapon: "0:0", mounts: ["mount:0", "mount:1"], accuracy: 0, target: { kind: "unit", id: "wave-berserker" } } });
  const riders = gm.received.flatMap((m) => (m.type === "encounter_change" && m.resolution !== undefined ? [m.resolution] : []));
  expect(riders).toHaveLength(1);
  return riders[0]!;
}

describe("the game-night chain replays with a link step at the forced attack's boundary", () => {
  const rider = replayTheChain();
  const steps = rider.steps as ResolvedStep[];

  function withoutFx(step: Extract<ResolvedStep, { op: "to_hit" }>): ResolvedStep {
    const { fx: _fx, ...rest } = step;
    return rest;
  }

  test("the record is landing-zone.log line 520 step for step, plus one link, with Aggression's latch on its round cap", () => {
    // The log predates the attack `fx` descriptor (`attack-animations`), so it is set aside here.
    const unlinked: ResolvedStep[] = steps.filter((s) => s.op !== "link").map((s) => (s.op === "to_hit" ? withoutFx(s) : s));
    // It also predates `event-engine-costs` 6.2 (BC-066): the "Aggression Spent" marker leaves the
    // record and the round cap's use joins it at the end, where the attack's cap uses settle.
    const logged = GAME_NIGHT_CHAIN_LOG_STEPS.filter((s) => !(s.op === "status_add" && s.status === "Aggression Spent"));
    expect(unlinked).toEqual([...logged, { op: "resource_delta", target: "wave-berserker", key: "consume_cap:aggression", delta: 1 }]);
    expect(steps.filter((s) => s.op === "link")).toHaveLength(1);
  });

  test("the link opens the Berserker's swing: after the Bus's hit, before the Chain Axe's to-hit", () => {
    const at = steps.findIndex((s) => s.op === "link");
    expect(steps.slice(0, at).map((s) => s.op)).toEqual(["to_hit", "damage", "hp_delta"]);
    expect(steps[at + 1]).toMatchObject({ op: "to_hit", attacker: "wave-berserker", target: "boss-prince" });
    const link = steps[at] as LinkStep;
    // The Berserker is class tier; naming Aggression and the Chain Axe in this record reveals both
    // (`decisions/0207`), so the room's disclosure walk leaves them named.
    expect(link).toEqual({
      op: "link",
      cause: "forced_attack",
      actor: "wave-berserker",
      target: "boss-prince",
      feature: { name: "npcf_aggression_berserker", carrier: "wave-berserker" },
      weapon: { name: "Chain Axe", id: "npcf_chain_axe_berserker", melee: true },
      pick: { from: ["boss-prince", BUS, "wave-assault"], roll: 1 },
    });
  });

  test("the captured record is the committed fixture the narrator and director goldens read", () => {
    expect(steps).toEqual(GAME_NIGHT_CHAIN_LINKED_STEPS);
  });

  test("the pick and the forced attack ride the link, not prose warnings (the Chain Axe no longer leaks through one)", () => {
    expect(rider.warnings ?? []).toEqual([]);
  });
});
