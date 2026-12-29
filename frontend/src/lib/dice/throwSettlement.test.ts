/**
 * The **awaitable throw** contract: a caller can hold an outcome back until that throw's dice have
 * stopped rolling, and — the part that matters more — can never be left holding one forever.
 *
 * Pure, so it is provable at all: `DiceStage` needs a real WebGL context to construct, and the
 * pub/sub this rides on is module-global. Same split as `dicePlayback.ts` / `throwProjection.ts`.
 */
import { describe, expect, test } from "bun:test";
import { createBatchLedger, createThrowTicket, SETTLE_CEILING_MS } from "./throwSettlement";

/** Resolve to `"settled"` if `done` wins the race, `"pending"` if it hasn't resolved by `ms`. */
async function raceSettle(done: Promise<void>, ms = 20): Promise<"settled" | "pending"> {
  return await Promise.race([
    done.then(() => "settled" as const),
    new Promise<"pending">((r) => setTimeout(() => r("pending"), ms)),
  ]);
}

describe("a throw ticket", () => {
  test("resolves its promise when settled, and settling twice is harmless", async () => {
    const { ticket, done } = createThrowTicket();
    expect(ticket.settled).toBe(false);
    expect(await raceSettle(done)).toBe("pending");

    ticket.settle();
    expect(ticket.settled).toBe(true);
    ticket.settle(); // idempotent — a ledger drain after a normal settle must not throw
    expect(await raceSettle(done)).toBe("settled");
  });

  test("tracks whether a visualizer claimed it — the thrower's 'are dice coming?' answer", () => {
    const { ticket } = createThrowTicket();
    expect(ticket.claimed).toBe(false);
    ticket.claim();
    expect(ticket.claimed).toBe(true);
  });

  /**
   * The release valve, and the reason it exists: a held card that never comes back is a strictly
   * worse failure than one that appears a beat early. Nothing outside this module can wedge a
   * hold — not a dropped batch, not a stage disposed mid-flight, not a callback that stops firing.
   */
  test("settles itself at the ceiling even if nobody ever settles it", async () => {
    const { ticket, done } = createThrowTicket(15);
    ticket.claim(); // claimed, so the controller will NOT release it — only the ceiling can
    expect(await raceSettle(done, 5)).toBe("pending");
    expect(await raceSettle(done, 60)).toBe("settled");
    expect(ticket.settled).toBe(true);
  });

  /**
   * The ceiling is derived from the recording budget, not tuned: `recordThrowBatch` force-settles
   * every die at `SIM_BUDGET_FRAMES` (200) recorded frames and `DiceStage` plays them back at
   * `RECORD_FPS * PLAYBACK_RATE` (120) frames/second, so no throw can tumble past 1667ms. This
   * pins that the ceiling stays clear of that structural maximum — if someone slows playback or
   * raises the sim budget, the gate must not start cutting real tumbles short.
   */
  test("the ceiling clears the longest tumble the recorder can produce", () => {
    const longestPossibleTumbleMs = (200 / (60 * 2)) * 1000; // SIM_BUDGET_FRAMES / (RECORD_FPS * PLAYBACK_RATE)
    expect(longestPossibleTumbleMs).toBeCloseTo(1666.7, 0);
    expect(SETTLE_CEILING_MS).toBeGreaterThan(longestPossibleTumbleMs);
  });
});

describe("the batch ledger", () => {
  test("releases exactly the throw whose batch settled", async () => {
    const ledger = createBatchLedger();
    const shot1 = createThrowTicket();
    const shot2 = createThrowTicket();
    ledger.register(1, shot1.ticket);
    ledger.register(2, shot2.ticket);
    expect(ledger.pending).toBe(2);

    ledger.settle(1);
    expect(await raceSettle(shot1.done)).toBe("settled");
    expect(await raceSettle(shot2.done)).toBe("pending");
    expect(ledger.pending).toBe(1);

    ledger.settle(2);
    expect(await raceSettle(shot2.done)).toBe("settled");
    expect(ledger.pending).toBe(0);
  });

  /**
   * The barrage shape end-to-end at this layer: two shots in flight, and the SECOND one's dice
   * land first (shot 2 was a bare damage pool, shot 1 a d20 that rolled longer). Each card is
   * released by its own dice, in whatever order those dice actually stop — not both at the end.
   */
  test("out-of-order settles release out of order", async () => {
    const ledger = createBatchLedger();
    const shot1 = createThrowTicket();
    const shot2 = createThrowTicket();
    ledger.register(0, shot1.ticket);
    ledger.register(1, shot2.ticket);

    ledger.settle(1);
    expect(await raceSettle(shot2.done)).toBe("settled");
    expect(await raceSettle(shot1.done)).toBe("pending");
    ledger.settle(0);
    expect(await raceSettle(shot1.done)).toBe("settled");
  });

  test("settling an unknown batch id is a no-op, not a throw", () => {
    const ledger = createBatchLedger();
    expect(() => ledger.settle(99)).not.toThrow();
    expect(ledger.pending).toBe(0);
  });

  /**
   * The stage is going away (unmount, or a rebuild after a lost WebGL context). Those batches
   * will never report a settle, so abandoning the wait has to RELEASE it — an orphaned wait is
   * the stuck-card failure.
   */
  test("settleAll releases every outstanding wait and empties the ledger", async () => {
    const ledger = createBatchLedger();
    const a = createThrowTicket();
    const b = createThrowTicket();
    ledger.register(0, a.ticket);
    ledger.register(1, b.ticket);

    ledger.settleAll();
    expect(await raceSettle(a.done)).toBe("settled");
    expect(await raceSettle(b.done)).toBe("settled");
    expect(ledger.pending).toBe(0);
  });
});
