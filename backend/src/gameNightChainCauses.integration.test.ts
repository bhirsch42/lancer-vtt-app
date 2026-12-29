/**
 * **The game-night chain's link brackets, derived from causes** (`event-engine-kernel` 4.4,
 * `decisions/0212` item 8). The chain is the one `gameNightChain.integration.test.ts` replays through
 * a real room: Brin's barrage hits the Berserker, Aggression forces a Chain Axe swing at the
 * Cataphract, and the Cataphract is destroyed. Here the same intent runs through `refereeIntent` with
 * a loop the test holds, and the brackets the committed `link` steps draw are read back off the cause
 * tree instead: one declaration per action, each forced one descended from the declaration that
 * triggered it. The link steps themselves still come from `forcedAttacks.ts` until `event-engine-chains`.
 */
import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { applyEncounter, emptyEncounter, squareCell, type Combatant, type EncounterState, type LinkStep } from "@lancer-vtt/domain";
import { createIntentLoop, loadOverlay, mergeOverlays, parseOverlayEntry, refereeIntent, scriptedDiceSource, SEED_OVERLAY, type Happened } from "@lancer-vtt/rules";
import { unwrap, type RequestBarrage } from "@lancer-vtt/shared";
import { GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../packages/rules/src/encounter/narrate/chain.fixtures";

const OVERLAY_DIR = join(import.meta.dir, "..", "..", "packs", "core-rulebook", "sidecar", "overlay");
const BUS = "fd03cdba-beec-427d-bf9a-6ec52509c25e";
const NIGHT_DICE = [19, 3, 3, 2, 1, 15, 1];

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

/** The four production combatants as they stood before the shot (`gameNightChain.integration.test.ts`'s `cast`). */
function board(): EncounterState {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "gameNightChain.combatants.fixture.json"), "utf8")) as Record<string, Combatant>;
  const until = { kind: "until_removed" as const };
  const cata = raw["boss-prince"]!;
  const cast: Combatant[] = [
    { ...raw[BUS]!, pos: squareCell(9, 20), statuses: [{ name: "Engaged", expiry: until }, { name: "Impaired", expiry: until }] },
    { ...raw["wave-berserker"]!, pos: squareCell(8, 20), statuses: [{ name: "Engaged", expiry: until }] },
    { ...cata, pos: squareCell(8, 21), current: { ...cata.current, hp: 1, structure: 2 }, statuses: cata.statuses.filter((s) => s.name !== "Destroyed") },
    { ...raw["wave-assault"]!, pos: squareCell(7, 20) },
  ];
  let s = emptyEncounter("chain", "chain");
  for (const c of cast) s = unwrap(applyEncounter(s, { type: "add_combatant", actorId: "gm", combatant: c })).state;
  return unwrap(applyEncounter(s, { type: "activate_unit", actorId: "gm", combatantId: BUS })).state;
}

describe("the game-night chain's brackets come out of the cause tree", () => {
  const intent: RequestBarrage = { type: "request_barrage", attacker: BUS, weapon: "0:0", mounts: ["mount:0", "mount:1"], accuracy: 0, target: { kind: "unit", id: "wave-berserker" } };
  const intentLoop = createIntentLoop(intent, scriptedDiceSource(NIGHT_DICE));
  const plan = refereeIntent(board(), intent, { actorId: "gm", dice: scriptedDiceSource([]), overlay: shippedOverlay(), checkpointConsumers: [], intentLoop });
  const log = intentLoop.loop.log;
  const byId = new Map(log.map((h) => [h.id, h]));
  const declarations = log.filter((h) => h.event.kind === "action_declared");
  const rootOf = (h: Happened): Happened => {
    let cur = h;
    while (cur.cause !== null) cur = byId.get(cur.cause.event)!;
    return cur;
  };

  test("the intent resolves, and the Cataphract ends Destroyed", () => {
    expect(plan.rejection).toBeUndefined();
    expect(plan.needsDecision).toBeUndefined();
    expect(plan.finalState.combatants["boss-prince"]?.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });

  test("one root, the Bus's declaration; every event descends from it", () => {
    expect(declarations[0]?.event).toMatchObject({ kind: "action_declared", actor: BUS, targets: ["wave-berserker"] });
    expect(log.every((h) => rootOf(h) === declarations[0])).toBe(true);
  });

  test("each later declaration is one link bracket: the same actor, target and order as the committed link steps", () => {
    const links = GAME_NIGHT_CHAIN_LINKED_STEPS.filter((s): s is LinkStep => s.op === "link");
    const brackets = declarations.slice(1).map((h) => (h.event.kind === "action_declared" ? { actor: h.event.actor, target: h.event.targets[0] } : undefined));
    expect(brackets).toEqual(links.map((l) => ({ actor: l.actor, target: l.target })));
    expect(brackets).toEqual([{ actor: "wave-berserker", target: "boss-prince" }]);
  });
});
