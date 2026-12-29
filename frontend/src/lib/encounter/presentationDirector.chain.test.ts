/**
 * **The game-night chain on the board, link by link** (`chained-resolution-sequence` Phase 2,
 * `decisions/0210`). The record is the engine-captured `GAME_NIGHT_CHAIN_LINKED_STEPS`: Brin's
 * Shotgun hits the Berserker, Aggression forces a Chain Axe swing at the Elite Cataphract, which
 * takes structure damage, rolls a 1 (Direct Hit) and is destroyed.
 *
 * Before this phase the board compiled the whole chain as one run behind one dice gate: all five
 * dice landed in the first second, and nothing said the Berserker was now acting. These tests pin
 * the per-link compile (focus ring, caption, per-link dice gate), that the director only asks for
 * a link's dice when it reaches that link, and that the cut keeps `applyResolved(prev, steps) ===
 * next` and the queue-empty invariant.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { applyResolved, emptyEncounter, squareCell, type Combatant, type EncounterState } from "@lancer-vtt/domain";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GAME_NIGHT_BERSERKER, GAME_NIGHT_BUS, GAME_NIGHT_CATAPHRACT, GAME_NIGHT_CHAIN_FEED, GAME_NIGHT_CHAIN_LINKED_STEPS } from "../../../../packages/rules/src/encounter/narrate/chain.fixtures";
import { chainSegments, segmentThrowKey } from "./chainSegments";
import { compileChain, compileResolution, withDiceGate, PresentationDirector, type AnimAnchor, type PresentationAnimator } from "./presentationDirector";

const names = (id: string) => GAME_NIGHT_CHAIN_FEED.names[id] ?? id;
const BUS = GAME_NIGHT_BUS;
const BERS = GAME_NIGHT_BERSERKER;
const CATA = GAME_NIGHT_CATAPHRACT;

/**
 * The four production units (`backend/src/gameNightChain.combatants.fixture.json`, copied from the
 * prod world) as they stood before the shot: the Cataphract at 1 HP and 2 structure, alive.
 */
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

/** Each beat as one readable line. */
function lines(beats: ReturnType<typeof compileChain>): string[] {
  return beats.map((b) => {
    if (b.kind === "focus") return `focus ${b.ids.map(names).join(" + ") || "-"}`;
    if (b.kind === "caption") return `caption ${b.text}`;
    if (b.kind === "projectile") return `projectile ${names(b.from)} -> ${names(b.id)}`;
    if ("float" in b && b.float !== null) return `${b.kind} ${names(b.id)} ${b.float.text}`;
    return `${b.kind} ${names(b.id)}`;
  });
}

describe("compileChain — the game-night chain compiles link by link", () => {
  const segments = chainSegments(GAME_NIGHT_CHAIN_LINKED_STEPS);

  test("two segments: Brin's shot, then the Berserker's Aggression swing", () => {
    expect(segments.map((s) => [s.index, s.link?.actor, s.steps.map((x) => x.op)])).toEqual([
      [0, undefined, ["to_hit", "damage", "hp_delta"]],
      [1, BERS, ["to_hit", "damage", "hp_delta", "structure_delta", "table_check", "destroy", "resource_delta", "resource_delta"]],
    ]);
  });

  test("the beat order: each link rings its actor and target and waits on its own dice; the swing opens with its caption", () => {
    const beats = compileChain(segments, { names, kind: "barrage", diceWait: () => () => Promise.resolve() });
    expect(lines(beats)).toEqual([
      "focus Little Red Bus + Berserker",
      "projectile Little Red Bus -> Berserker",
      "dice Berserker",
      "impact Berserker",
      "attack Berserker HIT -1",
      "focus Berserker + Elite Cataphract",
      "caption AGGRESSION — BERSERKER",
      "projectile Berserker -> Elite Cataphract",
      "dice Elite Cataphract",
      "impact Elite Cataphract",
      "attack Elite Cataphract HIT -7",
      "status Elite Cataphract -1 STRUCTURE",
      "status Elite Cataphract STRUCTURE: DIRECT HIT",
      "destroyed Elite Cataphract DESTROYED",
      "commit Little Red Bus",
      "commit Berserker",
      "focus -",
    ]);
  });

  test("a resolution with no link compiles exactly as before: no focus, no caption, one gate", () => {
    const plain = GAME_NIGHT_CHAIN_FEED.steps;
    const wait = () => Promise.resolve();
    const beats = compileChain(chainSegments(plain), { names, kind: "barrage", diceWait: () => wait });
    expect(beats).toEqual(withDiceGate(compileResolution(plain, undefined, "barrage"), wait));
    expect(beats.some((b) => b.kind === "focus" || b.kind === "caption")).toBe(false);
  });

  test("the partition property: the segments play back to exactly the record's state", () => {
    const prev = before();
    const whole = applyResolved(prev, GAME_NIGHT_CHAIN_LINKED_STEPS);
    const bySegment = segments.reduce((s, seg) => applyResolved(s, seg.link !== undefined ? [seg.link, ...seg.steps] : seg.steps), prev);
    expect(bySegment).toEqual(whole);
    // …and the link steps fold as no-ops: the linked record lands where the production record did.
    // The production record predates Aggression's round cap (BC-066): its marker becomes the cap's counter.
    const feed = GAME_NIGHT_CHAIN_FEED.steps.filter((s) => !(s.op === "status_add" && s.status === "Aggression Spent"));
    expect(whole).toEqual(applyResolved(prev, [...feed, { op: "resource_delta", target: BERS, key: "consume_cap:aggression", delta: 1 }]));
    expect(whole.combatants[CATA]!.statuses.some((s) => s.name === "Destroyed")).toBe(true);
  });

  test("segment throw keys: each segment throws under id#n; the bare id stays COMMS's card hold", () => {
    expect(segmentThrowKey("r1", 0)).toBe("r1#0");
    expect(segmentThrowKey("r1", 1)).toBe("r1#1");
  });
});

/** An animator that records what reached the renderer, in order; every call resolves at once. */
function recordingAnimator(): { anim: PresentationAnimator; calls: string[] } {
  const calls: string[] = [];
  const anchor = (a: AnimAnchor): string => (a.kind === "combatant" ? names(a.id) : "cell");
  const anim: PresentationAnimator = {
    move: () => Promise.resolve(),
    blink: () => Promise.resolve(),
    fadeIn: () => Promise.resolve(),
    fadeOut: () => Promise.resolve(),
    float: (id, spec) => {
      calls.push(`float ${names(id)} ${spec.text}${spec.tone === "caption" ? " (caption)" : ""}`);
      return Promise.resolve();
    },
    projectile: (from, to) => {
      calls.push(`projectile ${names(from)} -> ${anchor(to)}`);
      return Promise.resolve();
    },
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
  for (let i = 0; i < 40; i++) await Promise.resolve();
}

// The director warns (and snaps) when a drained queue left the board off authoritative; the chain
// must drain clean, not be rescued by that snap.
let warned: string[] = [];
const realWarn = console.warn;
beforeEach(() => {
  warned = [];
  console.warn = (...args: unknown[]) => void warned.push(args.join(" "));
});
afterEach(() => {
  console.warn = realWarn;
  expect(warned).toEqual([]);
});

describe("the director plays the chain link by link", () => {
  test("the swing's dice are asked for only when the board reaches the swing, after Brin's shot has fully played", async () => {
    const { anim, calls } = recordingAnimator();
    const d = new PresentationDirector(anim, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, GAME_NIGHT_CHAIN_LINKED_STEPS);
    const releases: Record<number, () => void> = {};
    d.ingestResolution(GAME_NIGHT_CHAIN_LINKED_STEPS, next, {
      kind: "barrage",
      diceWait: (segment) => () => {
        calls.push(`dice ${segment.index}`);
        return new Promise<void>((r) => (releases[segment.index] = r));
      },
    });
    await settle();
    // Brin's shot: flown, then held on its own dice.
    expect(calls).toEqual(["focus Little Red Bus + Berserker", "projectile Little Red Bus -> Berserker", "dice 0"]);
    releases[0]!();
    await settle();
    // Brin's shot lands; the ring moves; the caption names the Berserker's Aggression; the swing flies;
    // only now are the swing's dice asked for, and the board holds on them.
    expect(calls.slice(3)).toEqual([
      "float Berserker HIT -1",
      "focus Berserker + Elite Cataphract",
      "float Berserker AGGRESSION — BERSERKER (caption)",
      "projectile Berserker -> Elite Cataphract",
      "dice 1",
    ]);
    // While the swing's dice roll, the Cataphract still shows its pre-chain HP and is not destroyed.
    const held = d.getSnapshot()!.combatants[CATA]!;
    expect(held.current.hp).toBe(1);
    expect(held.statuses.some((s) => s.name === "Destroyed")).toBe(false);
    releases[1]!();
    await settle();
    expect(calls.slice(8)).toEqual(["float Elite Cataphract HIT -7", "float Elite Cataphract -1 STRUCTURE", "float Elite Cataphract STRUCTURE: DIRECT HIT", "float Elite Cataphract DESTROYED", "focus -"]);
    // Drained: the queue-empty invariant.
    expect(d.isAnimating()).toBe(false);
    expect(d.getSnapshot()).toEqual(next);
  });

  test("a skip mid-chain clears the focus ring with everything else", async () => {
    const { anim, calls } = recordingAnimator();
    let cleared = false;
    const d = new PresentationDirector({ ...anim, cancelAll: () => (cleared = true) }, () => null);
    const prev = before();
    d.snap(prev);
    const next = applyResolved(prev, GAME_NIGHT_CHAIN_LINKED_STEPS);
    d.ingestResolution(GAME_NIGHT_CHAIN_LINKED_STEPS, next, { diceWait: () => () => new Promise<void>(() => {}) });
    await settle();
    expect(calls[0]).toBe("focus Little Red Bus + Berserker");
    d.skip();
    expect(cleared).toBe(true);
    expect(d.getSnapshot()).toEqual(next);
  });
});
