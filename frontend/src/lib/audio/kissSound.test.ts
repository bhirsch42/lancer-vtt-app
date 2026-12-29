/**
 * Unit proof for `kissSound.ts`'s rate cap — {@link shouldPlayKiss}, the pure predicate extracted
 * so the policy is testable without a DOM/mocked `Audio` (this repo has no jsdom/headless
 * renderer to mount a real `<audio>` element through).
 *
 * Two things must hold, asserted independently so neither can hide behind the other: a spam burst
 * collapses to ONE play, AND a legitimately-spaced second kiss still fires. A cap that swallowed
 * everything would satisfy the first alone.
 */
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { playKissSound, shouldPlayKiss } from "./kissSound";

/**
 * Install a global stub and return its restore function.
 *
 * **Why `defineProperty` and not a plain assignment.** A bare
 * `(globalThis as {…}).localStorage = fake` works in a lone `bun test` of this file, and throws
 * `TypeError: Attempted to assign to readonly property` the moment ANY sibling file in the same
 * process brings up a DOM environment that defines `localStorage` as a readonly accessor. That is
 * a MERGE-ONLY failure: each file runs green alone, and the red appears only once both land in
 * one process — which `bun run test` does, since shared+frontend+packages share a shard.
 *
 * Restoring the captured DESCRIPTOR matters as much as installing: a `delete globalThis.x` teardown
 * would remove the host environment's own `localStorage` from every test that runs after this file,
 * exporting the breakage instead of containing it.
 */
function installGlobal(name: string, value: unknown): () => void {
  const prior = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  return () => {
    if (prior) Object.defineProperty(globalThis, name, prior);
    else delete (globalThis as Record<string, unknown>)[name];
  };
}

/**
 * A minimal manual test double for `HTMLAudioElement`, assigned directly to `globalThis.Audio`
 * for the duration of one test and restored after. This repo has no jsdom/happy-dom wired into
 * the plain `bun:test` environment, so `playKissSound`'s real `new Audio(...)` line is otherwise
 * unreachable from a unit test. Stubs just enough to observe whether construction happened —
 * nothing plays, nothing decodes, no real audio subsystem touched.
 */
class FakeAudio {
  static instances: string[] = [];
  src: string;
  constructor(src: string) {
    this.src = src;
    FakeAudio.instances.push(src);
  }
  play(): Promise<void> {
    return Promise.resolve();
  }
}

// An arbitrary epoch anchor, far from the `lastPlayedAt = 0` "never played" sentinel that
// `kissSound.ts` module-initializes to. Using small literals (e.g. `now = 0`) for "the first
// call" would collide with that sentinel and assert something that can never happen in
// production, where `Date.now()` is always a huge real timestamp.
const BASE = 10_000;

/**
 * Simulates `playKissSound()`'s own bookkeeping (a `lastPlayedAt` that only advances on an actual
 * fire) against a sequence of call timestamps, using the real predicate under test.
 */
function simulate(callTimesMs: number[], capMs?: number): boolean[] {
  let lastPlayedAt = 0;
  const fired: boolean[] = [];
  for (const t of callTimesMs) {
    const fire = capMs === undefined ? shouldPlayKiss(t, lastPlayedAt) : shouldPlayKiss(t, lastPlayedAt, capMs);
    fired.push(fire);
    if (fire) lastPlayedAt = t;
  }
  return fired;
}

describe("shouldPlayKiss — the rate-cap predicate", () => {
  test("the very first call ever (lastPlayedAtMs = 0, the module's never-played sentinel) fires", () => {
    expect(shouldPlayKiss(BASE, 0, 400)).toBe(true);
    expect(shouldPlayKiss(BASE + 50, 0, 400)).toBe(true);
  });

  test("a call inside the cap window is dropped", () => {
    expect(shouldPlayKiss(BASE + 399, BASE, 400)).toBe(false);
    expect(shouldPlayKiss(BASE + 1, BASE, 400)).toBe(false);
  });

  test("a call exactly at the cap boundary fires (>=, not >)", () => {
    expect(shouldPlayKiss(BASE + 400, BASE, 400)).toBe(true);
  });

  test("a call past the cap window fires", () => {
    expect(shouldPlayKiss(BASE + 401, BASE, 400)).toBe(true);
    expect(shouldPlayKiss(BASE + 1000, BASE, 400)).toBe(true);
  });

  test("a 20-kiss spam burst (5ms apart) collapses to exactly one fire — the drop happens", () => {
    const times = Array.from({ length: 20 }, (_, i) => BASE + i * 5); // 5ms apart — well inside 400ms
    const fired = simulate(times, 400);
    expect(fired.filter(Boolean)).toHaveLength(1);
    expect(fired[0]).toBe(true);
    expect(fired.slice(1).every((f) => f === false)).toBe(true);
  });

  test("two genuinely distinct kisses, seconds apart, BOTH fire — the cap doesn't swallow real plays", () => {
    // 2s apart — well past the 400ms cap. Distinguishes a real rate cap from a "play once ever" bug.
    const fired = simulate([BASE, BASE + 2000], 400);
    expect(fired).toEqual([true, true]);
  });

  test("a burst followed by a genuinely later kiss: the burst collapses, the later one still fires", () => {
    const burst = Array.from({ length: 5 }, (_, i) => BASE + i * 10); // all inside the cap
    const later = burst[burst.length - 1]! + 1000; // well past the cap from the burst's own fire
    const fired = simulate([...burst, later], 400);
    expect(fired.filter(Boolean)).toHaveLength(2); // the burst's first hit + the later one
    expect(fired[0]).toBe(true);
    expect(fired[fired.length - 1]).toBe(true);
  });

  test("the production default cap (no capMs arg) is 400ms", () => {
    expect(shouldPlayKiss(BASE + 399, BASE)).toBe(false);
    expect(shouldPlayKiss(BASE + 400, BASE)).toBe(true);
  });
});

// The rate-cap tests above exercise the pure predicate; this is the only place that proves the
// exported function actually CONSTRUCTS an Audio for the asset. Without it, `playKissSound` could
// stop playing entirely and every remaining test here would still pass.
describe("playKissSound — the real call path", () => {
  let restoreAudio: () => void = () => {};

  beforeEach(() => {
    FakeAudio.instances.length = 0;
    restoreAudio = installGlobal("Audio", FakeAudio);
  });

  afterEach(() => {
    restoreAudio();
  });

  test("constructs an Audio element for the kiss.mp3 asset", () => {
    playKissSound();
    expect(FakeAudio.instances).toHaveLength(1);
    expect(FakeAudio.instances[0]).toContain("kiss.mp3");
  });
});
