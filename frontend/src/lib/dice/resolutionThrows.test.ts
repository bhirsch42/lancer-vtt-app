/**
 * The **rendezvous** between a resolution's dice throw and whoever is holding its reveal.
 *
 * The property that carries the whole design is order-independence. `CombatApp` throws the dice
 * off `encounter.latestResolution`, while `usePresentationDirector` — declared earlier in the same
 * component, so its effect runs FIRST — compiles the same resolution into board beats. The waiter
 * genuinely can, and normally does, ask before the thrower has registered. If that case needed a
 * timing assumption the whole gate would be a guess; it doesn't, because a lookup for an
 * unregistered key returns a promise the registration then fulfils.
 */
import { afterEach, describe, expect, test } from "bun:test";
import { awaitResolutionThrow, registerResolutionThrow, resetResolutionThrows } from "./resolutionThrows";

afterEach(() => resetResolutionThrows());

async function state(p: Promise<void>, ms = 20): Promise<"settled" | "pending"> {
  return await Promise.race([p.then(() => "settled" as const), new Promise<"pending">((r) => setTimeout(() => r("pending"), ms))]);
}

/** A promise plus its resolver — a throw whose dice this test lands by hand. */
function deferred(): { promise: Promise<void>; land: () => void } {
  let land!: () => void;
  const promise = new Promise<void>((r) => (land = r));
  return { promise, land };
}

describe("resolution throw rendezvous", () => {
  test("register first, then await: releases when the dice land", async () => {
    const dice = deferred();
    registerResolutionThrow("7", dice.promise);
    const wait = awaitResolutionThrow("7");
    expect(await state(wait)).toBe("pending");
    dice.land();
    expect(await state(wait)).toBe("settled");
  });

  /** The real effect order in `CombatApp`, and the reason this is a registry rather than a prop. */
  test("await FIRST, then register: the wait is fulfilled retroactively, with no timing assumption", async () => {
    const wait = awaitResolutionThrow("7");
    expect(await state(wait)).toBe("pending");

    const dice = deferred();
    registerResolutionThrow("7", dice.promise);
    expect(await state(wait)).toBe("pending"); // registered, but the dice are still in the air
    dice.land();
    expect(await state(wait)).toBe("settled");
  });

  test("an already-resolved registration (a resolution that threw nothing) releases at once", async () => {
    registerResolutionThrow("7", Promise.resolve());
    expect(await state(awaitResolutionThrow("7"))).toBe("settled");
  });

  test("keys don't bleed: one resolution's dice never release another's hold", async () => {
    const first = deferred();
    const second = deferred();
    registerResolutionThrow("1", first.promise);
    registerResolutionThrow("2", second.promise);
    const waitFirst = awaitResolutionThrow("1");
    const waitSecond = awaitResolutionThrow("2");

    first.land();
    expect(await state(waitFirst)).toBe("settled");
    expect(await state(waitSecond)).toBe("pending");
    second.land();
    expect(await state(waitSecond)).toBe("settled");
  });

  test("two waiters on the same resolution — the board and (Phase 3) the card — both release", async () => {
    const dice = deferred();
    registerResolutionThrow("7", dice.promise);
    const board = awaitResolutionThrow("7");
    const card = awaitResolutionThrow("7");
    dice.land();
    expect(await state(board)).toBe("settled");
    expect(await state(card)).toBe("settled");
  });

  /**
   * The one shape that leaves a waiter sitting: a resolution observed but never registered (the
   * caller contract broken, or the thrower unmounted between the two). The ceiling turns that into
   * a late reveal instead of one that never comes.
   */
  test("a registration that never arrives is released by the ceiling", async () => {
    const wait = awaitResolutionThrow("7", 15);
    expect(await state(wait, 5)).toBe("pending");
    expect(await state(wait, 60)).toBe("settled");
  });

  test("a rejected throw promise still releases the wait — a broken thrower must not wedge a reveal", async () => {
    registerResolutionThrow("7", Promise.reject(new Error("stage exploded")));
    expect(await state(awaitResolutionThrow("7"))).toBe("settled");
  });

  test("the first registration wins — a duplicate can neither re-arm nor extend a settled hold", async () => {
    const first = deferred();
    const second = deferred();
    registerResolutionThrow("7", first.promise);
    registerResolutionThrow("7", second.promise);
    const wait = awaitResolutionThrow("7");
    first.land();
    expect(await state(wait)).toBe("settled");
  });

  /**
   * A four-hour session is thousands of resolutions; the map is bounded so it doesn't accumulate
   * one entry per attack. Eviction is safe by construction — it discards a rendezvous, never a
   * promise a waiter is already holding.
   */
  test("old resolutions are evicted, and evicting one doesn't disturb a wait already in hand", async () => {
    const dice = deferred();
    registerResolutionThrow("old", dice.promise);
    const wait = awaitResolutionThrow("old");
    for (let i = 0; i < 20; i++) registerResolutionThrow(`filler-${i}`, Promise.resolve());
    dice.land();
    expect(await state(wait)).toBe("settled");
  });
});

describe("a chain card held on a person, not only on dice (`chained-resolution-sequence` 3.3)", () => {
  test("an unbounded registration outlives the waiter's ceiling; a plain one does not", async () => {
    const held = deferred();
    registerResolutionThrow("chain", held.promise, { unbounded: true });
    registerResolutionThrow("plain", deferred().promise);
    const chainWait = awaitResolutionThrow("chain", 10);
    const plainWait = awaitResolutionThrow("plain", 10);
    expect(await state(plainWait, 40)).toBe("settled");
    expect(await state(chainWait, 40)).toBe("pending");
    held.land();
    expect(await state(chainWait)).toBe("settled");
  });

  test("a waiter that asked before the unbounded registration landed is not cut short by its ceiling either", async () => {
    const wait = awaitResolutionThrow("late", 15);
    const held = deferred();
    registerResolutionThrow("late", held.promise, { unbounded: true });
    expect(await state(wait, 50)).toBe("pending");
    held.land();
    expect(await state(wait)).toBe("settled");
  });
});
