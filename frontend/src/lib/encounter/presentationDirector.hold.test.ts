/**
 * **Holds: the board pauses before the Elite Cataphract's structure check** (`chained-resolution-sequence`
 * Phase 3, `decisions/0210` items 3-6). The record is the engine-captured game-night chain.
 *
 * Pinned here: where the auto-hold cuts the chain; that every board stops under the stakes banner
 * and asks for the held die only after the release; that the board does not show the Cataphract
 * destroyed while the check is held (staged commits); that a skip fast-forwards to the hold and
 * never past it; and the latch and "hold next" rules in `sequenceHolds`.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyResolved, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { GAME_NIGHT_BERSERKER, GAME_NIGHT_BUS, GAME_NIGHT_CATAPHRACT, GAME_NIGHT_CHAIN_FEED, GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../../../packages/rules/src/encounter/narrate/chain.fixtures";
import { chainSegments, holdKey } from "./chainSegments";
import { compileChain, PresentationDirector, type PresentationAnimator } from "./presentationDirector";
import { awaitHoldRelease, holdOpens, holdsAutoRelease, isHoldReleased, noteGmPresent, releaseAllHolds, releaseHold, resetSequenceHolds } from "./sequenceHolds";

const names = (id: string) => GAME_NIGHT_CHAIN_FEED.names[id] ?? id;
const BUS = GAME_NIGHT_BUS;
const BERS = GAME_NIGHT_BERSERKER;
const CATA = GAME_NIGHT_CATAPHRACT;
const STEPS = GAME_NIGHT_CHAIN_LINKED_STEPS;
const AUTO = { checks: true, start: false };

// The director warns (and snaps) when a drained queue left the board off authoritative: a staged
// commit that never converged. Every test here must drain clean.
let warned: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warned = [];
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
});
afterEach(() => {
  console.warn = realWarn;
  resetSequenceHolds();
  expect(warned).toEqual([]);
});

/** The four production units as they stood before the shot (see `presentationDirector.chain.test.ts`). */
function before(): EncounterState {
  const raw = JSON.parse(readFileSync(join(import.meta.dir, "../../../../backend/src/gameNightChain.combatants.fixture.json"), "utf8")) as Record<string, Combatant>;
  const cata = raw[CATA]!;
  const cs: Combatant[] = [
    { ...raw[BUS]!, pos: squareCell(9, 20) },
    { ...raw[BERS]!, pos: squareCell(8, 20), statuses: [] },
    { ...cata, pos: squareCell(8, 21), current: { ...cata.current, hp: 1, structure: 2 }, statuses: [] },
    { ...raw["wave-assault"]!, pos: squareCell(7, 20) },
  ];
  return { ...emptyEncounter("lz", "lz"), combatants: Object.fromEntries(cs.map((c) => [c.id, c])) };
}

function recordingAnimator(): { anim: PresentationAnimator; calls: string[] } {
  const calls: string[] = [];
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float: (id, spec) => {
      calls.push(`float ${names(id)} ${spec.text}`);
      return Promise.resolve();
    },
    projectile: () => Promise.resolve(),
    impact: () => Promise.resolve(),
    techBurst: () => Promise.resolve(),
    shakeAndPulse: () => Promise.resolve(),
    sound: () => {},
    focus: (ids) => {
      calls.push(`focus ${ids.map(names).join(" + ") || "-"}`);
    },
    cancelAll: () => {},
  };
  return { anim, calls };
}

async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** Ingest the chain with auto-holds, recording which segments' dice the board asked for. */
function ingestHeld(d: PresentationDirector, next: EncounterState, asked: number[]): void {
  d.ingestResolution(STEPS, next, {
    kind: "barrage",
    holds: AUTO,
    diceWait: (segment) => () => {
      asked.push(segment.index);
      return Promise.resolve();
    },
    holdWait: (segment) => {
      const key = holdKey("r1", segment.index);
      return { key, wait: () => awaitHoldRelease(key) };
    },
  });
}

describe("where the auto-hold cuts the game-night chain", () => {
  test("three segments: Brin's shot, the Berserker's swing up to the structure point, then the held check", () => {
    const segments = chainSegments(STEPS, AUTO);
    expect(segments.map((s) => [s.index, s.link?.actor ?? null, s.hold === undefined ? null : s.hold === "start" ? "start" : s.hold.kind, s.steps.map((x) => x.op)])).toEqual([
      [0, null, null, ["to_hit", "damage", "hp_delta"]],
      [1, BERS, null, ["to_hit", "damage", "hp_delta", "structure_delta"]],
      [2, null, "structure_damage", ["table_check", "destroy", "resource_delta", "resource_delta"]],
    ]);
  });

  test("the beats: the ring closes on the Cataphract, the hold waits, and only then does its die roll and the verdict float", () => {
    const beats = compileChain(chainSegments(STEPS, AUTO), {
      names,
      kind: "barrage",
      diceWait: () => () => Promise.resolve(),
      holdWait: () => ({ key: "k", wait: () => Promise.resolve() }),
    });
    const tail = beats.slice(beats.findIndex((b) => b.kind === "status" && b.float.text === "-1 STRUCTURE"));
    expect(tail.map((b) => (b.kind === "hold" ? `hold ${b.hold.stakes}` : b.kind === "focus" ? `focus ${b.ids.map(names).join(" + ") || "-"}` : "float" in b && b.float !== null ? `${b.kind} ${b.float.text}` : b.kind))).toEqual([
      "status -1 STRUCTURE",
      "focus Elite Cataphract",
      "hold STRUCTURE CHECK · ELITE CATAPHRACT · 1 STRUCTURE LEFT · ROLLS 1D6",
      "dice",
      "status STRUCTURE: DIRECT HIT",
      "destroyed DESTROYED",
      "commit",
      "commit",
      "focus -",
    ]);
  });

  test("the GM's \"hold next\" holds before the whole resolution, naming who rolls", () => {
    const segments = chainSegments(STEPS, { checks: false, start: true });
    expect(segments[0]!.hold).toBe("start");
    const beats = compileChain(segments, { names, diceWait: () => () => Promise.resolve(), holdWait: () => ({ key: "k", wait: () => Promise.resolve() }) });
    const hold = beats.find((b) => b.kind === "hold");
    expect(hold?.kind === "hold" ? hold.hold : undefined).toEqual({ key: "k", stakes: "THE GM HOLDS THE ROLL · LITTLE RED BUS", roller: BUS });
    expect(beats.findIndex((b) => b.kind === "hold")).toBeLessThan(beats.findIndex((b) => b.kind === "projectile"));
  });
});

describe("the director at a hold", () => {
  test("every board stops under the stakes, unspoiled, and rolls the held die only after Roll it", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, STEPS);
    const asked: number[] = [];
    ingestHeld(d, next, asked);
    expect(d.hasHoldAhead()).toBe(true);
    await settle();

    // At the hold: the banner's stakes, the outcome only for the GM's peek, the roller.
    expect(d.getHold()).toEqual({ key: "r1#hold#2", stakes: "STRUCTURE CHECK · ELITE CATAPHRACT · 1 STRUCTURE LEFT · ROLLS 1D6", roller: CATA, outcome: "Direct Hit" });
    expect(calls.at(-1)).toBe("focus Elite Cataphract");
    expect(calls).toContain("float Elite Cataphract -1 STRUCTURE");
    expect(calls.some((c) => c.includes("DIRECT HIT") || c.includes("DESTROYED"))).toBe(false);
    // The held die is not asked for yet; the first two segments' were.
    expect(asked).toEqual([0, 1]);
    // The board shows the Cataphract hit and down a structure point, NOT destroyed.
    const shown = d.getSnapshot()!.combatants[CATA]!;
    expect(shown.current.structure).toBe(1);
    expect(shown.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    // …even though the authoritative state already says it is.
    expect(next.combatants[CATA]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);

    releaseHold("r1#hold#2");
    await settle();
    expect(asked).toEqual([0, 1, 2]);
    expect(calls.slice(-3)).toEqual(["float Elite Cataphract STRUCTURE: DIRECT HIT", "float Elite Cataphract DESTROYED", "focus -"]);
    expect(d.getHold()).toBeNull();
    expect(d.hasHoldAhead()).toBe(false);
    expect(d.getSnapshot()).toEqual(next);
  });

  test("a release that lands before the board reaches the hold (a board running behind) lets it pass straight through", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    releaseHold("r1#hold#2");
    const next = applyResolved(prev, STEPS);
    ingestHeld(d, next, []);
    await settle();
    expect(calls.at(-1)).toBe("focus -");
    expect(d.getSnapshot()).toEqual(next);
  });

  test("skip fast-forwards to the hold and stops there; skip at the hold does nothing", async () => {
    const { anim } = recordingAnimator();
    // Brin's dice never land on their own: only a skip gets the board past them.
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, STEPS);
    d.ingestResolution(STEPS, next, {
      holds: AUTO,
      diceWait: (segment) => (segment.index === 0 ? () => new Promise<void>(() => {}) : () => Promise.resolve()),
      holdWait: (segment) => {
        const key = holdKey("r1", segment.index);
        return { key, wait: () => awaitHoldRelease(key) };
      },
    });
    await settle();
    expect(d.getHold()).toBeNull();
    d.skip();
    await settle();
    expect(d.getHold()?.key).toBe("r1#hold#2");
    const atHold = d.getSnapshot()!;
    expect(atHold.combatants[BERS]!.current.hp).toBe(next.combatants[BERS]!.current.hp);
    expect(atHold.combatants[CATA]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    d.skip();
    await settle();
    expect(d.getHold()?.key).toBe("r1#hold#2");
    expect(d.getSnapshot()!.combatants[CATA]!.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    releaseHold("r1#hold#2");
    await settle();
    expect(d.getSnapshot()).toEqual(next);
  });
});

describe("a hold never wedges the board", () => {
  test("a snap at a hold (a reconnect) clears it, and the next resolution animates at once instead of stranding behind it", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, STEPS);
    ingestHeld(d, next, []);
    await settle();
    expect(d.getHold()?.key).toBe("r1#hold#2");
    d.snap(next); // the reconnect: nobody will ever release r1's hold now
    expect(d.getHold()).toBeNull();
    const at = calls.length;
    // A plain follow-up resolution: the Berserker's Aggression latch drops (nothing chained).
    const after = applyResolved(next, [{ op: "status_remove", target: BERS, status: "Aggression Spent" }]);
    d.ingestResolution([{ op: "status_remove", target: BERS, status: "Aggression Spent" }], after, {});
    await settle();
    expect(calls.slice(at)).toEqual(["float Berserker -Aggression Spent"]);
    expect(d.getSnapshot()).toEqual(after);
  });

  test("Brin's dice landing after a skip fast-forwarded past them do not start a second pump", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, STEPS);
    let landBrin!: () => void;
    d.ingestResolution(STEPS, next, {
      holds: AUTO,
      diceWait: (segment) => (segment.index === 0 ? () => new Promise<void>((r) => (landBrin = r)) : () => Promise.resolve()),
      holdWait: (segment) => {
        const key = holdKey("r1", segment.index);
        return { key, wait: () => awaitHoldRelease(key) };
      },
    });
    await settle();
    d.skip();
    await settle();
    expect(d.getHold()?.key).toBe("r1#hold#2");
    const atHold = calls.length;
    landBrin(); // the stale pump wakes: it must not drain anything
    await settle();
    expect(calls.length).toBe(atHold);
    expect(d.getHold()?.key).toBe("r1#hold#2");
    releaseHold("r1#hold#2");
    await settle();
    expect(calls.slice(atHold)).toEqual(["float Elite Cataphract STRUCTURE: DIRECT HIT", "float Elite Cataphract DESTROYED", "focus -"]);
    expect(d.getSnapshot()).toEqual(next);
  });
});

describe("sequenceHolds: the latches", () => {
  test("a latch is order-agnostic: released before or after it is awaited, the waiter passes", async () => {
    let passed = false;
    void awaitHoldRelease("a").then(() => (passed = true));
    await settle();
    expect(passed).toBe(false);
    releaseHold("a");
    await settle();
    expect(passed).toBe(true);
    releaseHold("b");
    expect(isHoldReleased("b")).toBe(true);
    await awaitHoldRelease("b");
  });

  test("the GM leaving opens every hold and makes new ones open on arrival, until the GM is back", async () => {
    let passed = false;
    void awaitHoldRelease("c").then(() => (passed = true));
    releaseAllHolds();
    await settle();
    expect(passed).toBe(true);
    expect(holdsAutoRelease()).toBe(true);
    noteGmPresent();
    expect(holdsAutoRelease()).toBe(false);
  });

  test("holdOpens: while no GM is on the board a hold opens at once; with one back it waits for Roll it (4.4)", async () => {
    releaseAllHolds();
    await holdOpens("d");
    noteGmPresent();
    let passed = false;
    void holdOpens("e").then(() => (passed = true));
    await settle();
    expect(passed).toBe(false);
    releaseHold("e");
    await settle();
    expect(passed).toBe(true);
  });
});
