/**
 * `<DiceOverlay>`'s **stage lifetime + throw-delivery** contract: one stage is built at boot and
 * held for the session, every requested throw reaches it, and every throw's readout stays
 * readable. The delivery half is a Lancer *barrage* property — a barrage is two weapon attacks
 * resolved as two separate server round trips, so the overlay routinely takes two throws in quick
 * succession and must not lose either one.
 *
 * **The lifetime half** is what most of this file guards: one stage, built and `warmup()`'d
 * during the mounting commit, never rebuilt; `onIdle` stops the rAF loop and hides the canvas
 * instead of tearing anything down. Building per-throw instead would mean a WebGL context
 * creation *and* a full shader compile on every roll, synchronously, in the click path of
 * someone's turn.
 *
 * That leaves three delivery windows, two of which are closed by construction:
 *
 *  1. **The stage-build window** — a throw arriving before any stage exists — is gone on the
 *     healthy path: the build effect is declared before the subscription effect, so nothing can
 *     hand the overlay a throw until the boot stage exists or has failed. It survives only on the
 *     **failure** path (no WebGL context ⇒ no stage ⇒ a throw asks for a rebuild), where the queue
 *     is load-bearing and is pinned below.
 *  2. **The teardown window** — a throw landing between `onIdle` and a disposal commit, on a
 *     stage whose RAF loop had already stopped — is gone outright. Nothing is disposed; the throw
 *     restarts the loop on the same stage. Pinned as "idle then throw again reuses the stage."
 *  3. **The live window** (a stage exists) — the control.
 *
 * The readout is the other half: a single overwriting slot would let a barrage's second shot erase
 * the first shot's number before anyone read it, so it is a short stack.
 *
 * `DiceStage` itself is browser-only (a real `THREE.WebGLRenderer` needs a real WebGL context), so
 * it's `mock.module`-swapped for a recording fake — this test is about the overlay's delivery
 * wiring, not the engine. The engine's own contracts are proven in `dicePlayback.test.ts`
 * (batch lifecycle) and `bakedCorrection.test.ts` (landing/containment).
 */
import { GlobalRegistrator } from "@happy-dom/global-registrator";

/**
 * **Register/unregister in a matched pair — see the `afterAll` at the bottom.** `register()`
 * `defineProperty`s happy-DOM's `Response`/`WebSocket`/`fetch`/… onto `globalThis` permanently,
 * and `bun test` runs a whole shard in ONE process, so an unpaired registration is inherited by
 * every file that runs after this one. `lib/dice/` sorts BEFORE `lib/encounter/`, `lib/game/`,
 * `lib/roster/` and `routes/` — i.e. before essentially every real-ws integration test in the
 * shard. Measured: without the unregister this file reds 18 of them, with
 * `error: Unhandled error. (ErrorEvent …)` thrown from inside `ws` — a failure that points
 * nowhere near this file. `lib/encounter/RoomInspector.flow.test.tsx` documents the idiom at length.
 */
const REGISTERED_BY_THIS_FILE = !GlobalRegistrator.isRegistered;
if (REGISTERED_BY_THIS_FILE) GlobalRegistrator.register();
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

import { afterAll, afterEach, beforeEach, describe, expect, jest, mock, test } from "bun:test";
import type { Root } from "react-dom/client";

/** One fake stage instance's recorded life. */
type FakeStageLog = {
  id: number;
  /** Every batch pushed at it, as its die count (`-1` for the dev `throwDie` path). */
  throws: number[];
  disposed: boolean;
  /** How many times `warmup()` was called — 1, at boot, and never again. */
  warmups: number;
  /** Fire the stage's `onIdle` — "my last die lingered out, the loop stopped." */
  fireIdle: () => void;
  /**
   * Fire the stage's `onBatchSettled` for the nth throw this stage took (0-based) — "shot n's
   * dice have stopped rolling," which the real stage announces per batch, well before `onIdle`.
   */
  settleThrow: (nth: number) => void;
};

const stages: FakeStageLog[] = [];

/**
 * Set to make the next `new FakeDiceStage(...)` throw, standing in for `THREE.WebGLRenderer`
 * failing to get a context. Reset in `beforeEach`.
 */
let stageConstructorThrows = false;

class FakeDiceStage {
  private readonly log: FakeStageLog;
  /** Batch ids handed out, mirroring the real stage's monotonic-per-stage `dicePlayback` ids. */
  private nextBatchId = 0;
  /** Batch ids spawned and not yet announced as settled — what `dispose()` has to release. */
  private readonly live = new Set<number>();
  constructor(_canvas: HTMLCanvasElement, callbacks: { onIdle?: () => void; onBatchSettled?: (id: number) => void }) {
    if (stageConstructorThrows) throw new Error("THREE.WebGLRenderer: Error creating WebGL context.");
    const settle = (batchId: number): void => {
      if (!this.live.delete(batchId)) return;
      callbacks.onBatchSettled?.(batchId);
    };
    this.log = {
      id: stages.length,
      throws: [],
      disposed: false,
      warmups: 0,
      fireIdle: () => callbacks.onIdle?.(),
      // The nth throw's batch id is n, because this stage hands them out in throw order.
      settleThrow: (nth) => settle(nth),
    };
    this.settle = settle;
    stages.push(this.log);
  }
  private readonly settle: (batchId: number) => void;
  warmup(): void {
    this.log.warmups += 1;
  }
  programCount(): number {
    return this.log.warmups === 0 ? 0 : 2;
  }
  private spawn(dieCount: number): number {
    this.log.throws.push(dieCount);
    const batchId = this.nextBatchId++;
    this.live.add(batchId);
    return batchId;
  }
  throwDie(): number {
    return this.spawn(-1);
  }
  throwSpecs(specs: readonly unknown[]): number {
    return this.spawn(specs.length);
  }
  dispose(): void {
    this.log.disposed = true;
    // The real stage announces every still-tumbling batch on its way out, so an abandoned wait is
    // released rather than orphaned. The fake has to do the same or the tests would prove the
    // overlay's `settleAll` belt where the stage's own braces are what run in production.
    for (const batchId of [...this.live]) this.settle(batchId);
  }
}

mock.module("./DiceStage", () => ({ DiceStage: FakeDiceStage }));

// react/react-dom (and anything importing them) must load AFTER GlobalRegistrator.register().
const { act } = await import("react");
const { createRoot } = await import("react-dom/client");
const { DiceOverlay, TOAST_MS } = await import("./DiceOverlay");
const { throwRoll, throwSteps } = await import("./diceController");
const { roll, scriptedDiceSource } = await import("@lancer-vtt/rules");
const { MAX_VISUALIZED_DICE } = await import("./throwProjection");
type ResolvedStep = import("@lancer-vtt/domain").ResolvedStep;

/** A scripted `RollResult` — `count` dice of `sides`, landing on `faces`. */
function scripted(count: number, sides: number, faces: number[]) {
  return roll({ count, sides }, scriptedDiceSource(faces));
}

/**
 * Mounted roots, torn down in `afterEach` rather than at the end of each test body: the overlay
 * subscribes to a **module-global** throw bus, so a test that fails before its own unmount would
 * otherwise leak a live subscriber into every later test (an extra stage per leaked overlay).
 */
const mounted: { host: HTMLElement; root: Root }[] = [];

/** Mount the overlay into a fresh host; returns the host plus a flush helper. */
async function mountOverlay(): Promise<{ host: HTMLElement; root: Root; flush: () => Promise<void> }> {
  const host = document.createElement("div");
  document.body.appendChild(host);
  const root = createRoot(host);
  mounted.push({ host, root });
  await act(async () => {
    root.render(<DiceOverlay />);
  });
  // The stage is built synchronously in the effect, so one `act` pass would usually do — the
  // repeated drain is here because the overlay re-enters render/effect cycles of its own (a
  // session bump on `onIdle`, the queue drain's `setSummaries`), and a single pass can return
  // between them.
  const flush = async (): Promise<void> => {
    for (let i = 0; i < 5; i++) await act(async () => await Promise.resolve());
  };
  return { host, root, flush };
}

/** Every readout value currently on screen, newest first. */
function readouts(host: HTMLElement): string[] {
  return Array.from(host.querySelectorAll(".lvtt-dice-value")).map((n) => n.textContent!.trim());
}

/** The dice canvas's live class list — `lvtt-dice-idle` is the "no roll in flight" state. */
function canvasClass(host: HTMLElement): string {
  return host.querySelector(".lvtt-dice-canvas")?.className ?? "NO CANVAS";
}

describe("<DiceOverlay> holds one boot-built stage and delivers every throw to it", () => {
  beforeEach(() => {
    stages.length = 0;
    stageConstructorThrows = false;
  });

  afterEach(async () => {
    for (const { host, root } of mounted.splice(0)) {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  /**
   * The boot half: mounting alone — with no throw fired at all — must produce a constructed,
   * warmed stage on a mounted canvas.
   *
   * The `throws` assertion is not padding. A "queue was empty, throw a default dev d20" fallback
   * in the build effect is harmless while only a throw can start a session, and becomes a die
   * flung across every player's screen once the stage is built at boot. This keeps it out.
   */
  test("boot: the stage is constructed and warmed on mount, before any throw — and throws nothing", async () => {
    const { host } = await mountOverlay();

    expect(stages).toHaveLength(1);
    expect(stages[0]!.warmups).toBe(1);
    expect(stages[0]!.throws).toEqual([]);
    expect(readouts(host)).toEqual([]);

    // The canvas is mounted from the first render (a `WebGLRenderer`'s canvas can't be swapped
    // after construction, so it has to be the permanent one) and hidden while nothing is rolling.
    expect(canvasClass(host)).toContain("lvtt-dice-idle");

    // And the real-browser diagnostic seam reports the warm stage.
    expect(window.__diceStageDebug?.stageReady).toBe(true);
    expect(window.__diceStageDebug?.builds).toBe(1);
    expect(window.__diceStageDebug?.programCount()).toBeGreaterThan(0);
  });

  /**
   * Three rolls with a full settle between each must reuse the single boot stage — no second
   * construction, no `dispose()`, no second `warmup()`. Disposing on `onIdle` would put a WebGL
   * context creation + shader compile on EVERY roll.
   *
   * This also covers the teardown window: the throw after `onIdle` can't land on a dead stage,
   * because there is no teardown for it to race.
   */
  test("one stage for the session: roll → idle → roll → idle → roll never rebuilds, warms again, or disposes", async () => {
    const { host, flush } = await mountOverlay();
    expect(stages).toHaveLength(1);

    for (const [count, sides, faces] of [
      [1, 20, [11]],
      [2, 6, [5, 2]],
      [3, 6, [1, 2, 3]],
    ] as const) {
      await act(async () => {
        throwRoll(scripted(count, sides, [...faces]));
      });
      await flush();
      // Dice on the table ⇒ the canvas is showing.
      expect(canvasClass(host)).not.toContain("lvtt-dice-idle");
      // The batch settles and lingers out: the loop stops, and that is the WHOLE teardown.
      await act(async () => {
        stages[0]!.fireIdle();
      });
      await flush();
      expect(canvasClass(host)).toContain("lvtt-dice-idle");
    }

    expect(stages).toHaveLength(1);
    expect(stages[0]!.throws).toEqual([1, 2, 3]);
    expect(stages[0]!.warmups).toBe(1);
    expect(stages[0]!.disposed).toBe(false);
    expect(window.__diceStageDebug?.builds).toBe(1);
  });

  test("barrage: two throws in one React batch BOTH reach the boot stage, and both totals stay readable", async () => {
    const { host, flush } = await mountOverlay();

    await act(async () => {
      throwRoll(scripted(1, 20, [7]));
      throwRoll(scripted(2, 6, [3, 4]));
    });
    await flush();

    // Neither shot may be dropped, and both must land on the one stage.
    expect(stages).toHaveLength(1);
    expect(stages[0]!.throws).toEqual([1, 2]);

    // …and both numbers stay readable — shot 2 must not silently erase shot 1's total.
    expect(readouts(host)).toEqual(["2d6 = 7", "d20 = 7"]);
  });

  /**
   * A `DiceStage` that can't be built must cost the dice and nothing else. Construction happens at
   * boot, on every page load, so an escaping throw here would take the app down before anyone has
   * done anything at all.
   *
   * `new THREE.WebGLRenderer(...)` throws outright when the browser refuses a context — a driver
   * reset, a software/headless renderer, or too many live contexts on the page. The static import
   * puts that constructor on React's own call stack, where an escaping throw unmounts the tree —
   * blanking the whole encounter UI mid-fight to report a graphics problem.
   *
   * Measured, not theorized: the default e2e harness browser genuinely cannot get a WebGL context
   * (probed across every attribute configuration, webgl1 and webgl2, on a bare page with nothing
   * else holding one), and this exact throw takes `narrative-dice.e2e.ts` down — the roll never
   * reaches the COMMS feed, because the app is gone — unless the build effect catches it.
   */
  test("a stage that fails to construct at BOOT costs the dice, not the app — the readout still lands", async () => {
    stageConstructorThrows = true;
    // `act` re-throws whatever escapes React's commit, so a crashing build effect fails the test
    // right here, on the mount itself — before a single throw has been fired.
    const { host, flush } = await mountOverlay();
    expect(stages).toEqual([]);
    expect(window.__diceStageDebug?.stageReady).toBe(false);

    await act(async () => {
      throwRoll(scripted(2, 6, [5, 6]));
    });
    await flush();

    // Still no stage (the retry failed too)…
    expect(stages).toEqual([]);
    // …but the number the table actually needs is on screen anyway.
    expect(readouts(host)).toEqual(["2d6 = 11"]);

    // And it self-heals: `stageRef` stayed null rather than wedging, so once the context is
    // available again the very next throw rebuilds — warmed, on a freshly keyed canvas — and
    // tumbles normally.
    stageConstructorThrows = false;
    await act(async () => {
      throwRoll(scripted(1, 20, [17]));
    });
    await flush();

    expect(stages).toHaveLength(1);
    expect(stages[0]!.throws).toEqual([1]);
    expect(stages[0]!.warmups).toBe(1);
    expect(readouts(host)).toEqual(["d20 = 17", "2d6 = 11"]);
  });

  /**
   * The one delivery window the permanent stage does NOT close, so the queue stays and stays
   * pinned: with no stage (boot construction failed), a barrage's two shots arrive in one React
   * batch and both have to survive the single rebuild they jointly trigger. A one-slot pending
   * ref drops the first; a second `generation` bump re-keys the canvas out from under the stage
   * the first shot was just handed to.
   */
  test("rebuild window: a barrage arriving with no stage lands BOTH shots on the one rebuilt stage", async () => {
    stageConstructorThrows = true;
    const { host, flush } = await mountOverlay();
    expect(stages).toEqual([]);

    stageConstructorThrows = false;
    await act(async () => {
      throwRoll(scripted(1, 20, [7]));
      throwRoll(scripted(2, 6, [3, 4]));
    });
    await flush();

    expect(stages).toHaveLength(1);
    expect(stages[0]!.throws).toEqual([1, 2]);
    expect(readouts(host)).toEqual(["2d6 = 7", "d20 = 7"]);
  });

  test("the readout stack keeps the recent rolls, newest first, and ✕ dismisses one at a time", async () => {
    const { host, flush } = await mountOverlay();
    for (const [count, sides, faces] of [
      [1, 20, [4]],
      [2, 6, [1, 2]],
      [1, 20, [19]],
    ] as const) {
      await act(async () => {
        throwRoll(scripted(count, sides, [...faces]));
      });
      await flush();
    }
    expect(readouts(host)).toEqual(["d20 = 19", "2d6 = 3", "d20 = 4"]);

    // The newest's ✕ takes just that one.
    await act(async () => {
      host.querySelector<HTMLButtonElement>(".lvtt-dice-dismiss")!.click();
    });
    expect(readouts(host)).toEqual(["2d6 = 3", "d20 = 4"]);

  });
});

/**
 * The **awaitable throw**, end to end through the real overlay.
 *
 * `throw*` returns a promise that resolves when *that throw's* dice stop rolling, so a caller can
 * hold an outcome back until the table has actually seen the roll. The risk is all on the other
 * side of the contract: a promise that never resolves is an attack result stuck off the screen for
 * the rest of the session. So the cases pinned hardest here are the ones where **no dice are
 * coming** and the caller must proceed immediately.
 *
 * The three no-dice paths are structural, not hypothetical — each is a real branch: a resolution
 * that rolled nothing, a pool over `MAX_VISUALIZED_DICE`, and COMBAT.app closed so no overlay is
 * mounted at all.
 */
describe("a throw can be awaited, and never leaves a caller waiting on dice that aren't coming", () => {
  beforeEach(() => {
    stages.length = 0;
    stageConstructorThrows = false;
  });

  afterEach(async () => {
    for (const { host, root } of mounted.splice(0)) {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  /** `"settled"` if the throw's promise has resolved by `ms`, `"pending"` otherwise. */
  async function state(done: Promise<void>, ms = 20): Promise<"settled" | "pending"> {
    return await Promise.race([
      done.then(() => "settled" as const),
      new Promise<"pending">((r) => setTimeout(() => r("pending"), ms)),
    ]);
  }

  test("the promise stays pending while the dice tumble, and resolves when THAT batch settles", async () => {
    const { flush } = await mountOverlay();
    let done!: Promise<void>;
    await act(async () => {
      done = throwRoll(scripted(2, 6, [3, 4]));
    });
    await flush();

    expect(stages[0]!.throws).toEqual([2]);
    expect(await state(done)).toBe("pending");

    await act(async () => {
      stages[0]!.settleThrow(0);
    });
    expect(await state(done)).toBe("settled");
  });

  /**
   * The barrage property: shot 1's dice land while shot 2 is still airborne, and only shot 1's
   * caller is released. Releasing on the whole-stage `onIdle` instead would release every waiter
   * together, at the end — by which point the player has already seen some attacks resolve.
   */
  test("barrage: shot 1's wait ends on shot 1's dice, not on the whole barrage", async () => {
    const { flush } = await mountOverlay();
    let shot1!: Promise<void>;
    let shot2!: Promise<void>;
    await act(async () => {
      shot1 = throwRoll(scripted(1, 20, [7]));
      shot2 = throwRoll(scripted(2, 6, [3, 4]));
    });
    await flush();
    expect(stages[0]!.throws).toEqual([1, 2]);

    await act(async () => {
      stages[0]!.settleThrow(0);
    });
    expect(await state(shot1)).toBe("settled");
    expect(await state(shot2)).toBe("pending");

    await act(async () => {
      stages[0]!.settleThrow(1);
    });
    expect(await state(shot2)).toBe("settled");
  });

  /**
   * No-dice path 1 of 3: a resolution that rolled no dice at all — a pure move, a status
   * application. `throwSteps` short-circuits before the overlay ever hears about it.
   */
  test("no-dice path: a resolution that rolled nothing resolves immediately and throws nothing", async () => {
    const { flush } = await mountOverlay();
    let done!: Promise<void>;
    await act(async () => {
      done = throwSteps([{ op: "hp_delta", target: "B", delta: -6 }] as ResolvedStep[]);
    });
    await flush();

    expect(await state(done)).toBe("settled");
    expect(stages[0]!.throws).toEqual([]);
  });

  /**
   * No-dice path 2 of 3: a pool over `MAX_VISUALIZED_DICE` skips the tumble entirely and shows
   * only the readout. There is no batch to settle, so the caller must not be made to wait for one.
   */
  test("no-dice path: an oversized pool shows its number, tumbles nothing, and resolves immediately", async () => {
    const { host, flush } = await mountOverlay();
    const oversized = MAX_VISUALIZED_DICE + 1;
    let done!: Promise<void>;
    await act(async () => {
      done = throwRoll(scripted(oversized, 6, Array.from({ length: oversized }, () => 4)));
    });
    await flush();

    expect(await state(done)).toBe("settled");
    expect(stages[0]!.throws).toEqual([]); // never reached the stage…
    expect(readouts(host)).toHaveLength(1); // …but the number the table needs is on screen
  });

  /**
   * No-dice path 3 of 3: COMBAT.app is closed, so no overlay is mounted and nothing is subscribed
   * to the throw bus — while COMMS.app is still showing the card. This is also the shape of
   * `DiceFeedSubscriber`'s isolation invariant ("remove this one component and COMMS.app + the
   * feed are fully functional"): an unsubscribed bus must let every caller straight through.
   */
  test("no-dice path: with no overlay mounted at all, a throw resolves immediately", async () => {
    expect(stages).toEqual([]); // nothing mounted in this test
    const done = throwRoll(scripted(2, 6, [1, 2]));
    expect(await state(done)).toBe("settled");
  });

  /**
   * The abandonment case: the overlay goes away while dice are in the air (a route change, a
   * reconnect tearing the tree down). Those dice will never report a settle, so the wait has to be
   * released on the way out rather than orphaned — see `DiceStage.dispose` and the ledger's
   * `settleAll`.
   */
  test("an overlay unmounting mid-tumble releases the wait rather than orphaning it", async () => {
    const { host, root, flush } = await mountOverlay();
    let done!: Promise<void>;
    await act(async () => {
      done = throwRoll(scripted(1, 20, [11]));
    });
    await flush();
    expect(await state(done)).toBe("pending");

    await act(async () => {
      root.unmount();
    });
    // Torn down here rather than in `afterEach` — this test's subject IS the unmount.
    mounted.length = 0;
    host.remove();
    expect(await state(done)).toBe("settled");
    expect(stages[0]!.disposed).toBe(true);
  });
});

/**
 * Roll toasts leave by themselves (`dice-rework` item 16): {@link TOAST_MS} after the dice stop,
 * held while dice tumble or the stack is hovered, never more than three. Fake timers, so the clock
 * is the test's; `land` settles the stage (`fireIdle`) so the countdown can start.
 */
describe("<DiceOverlay> roll toasts auto-dismiss", () => {
  beforeEach(() => {
    stages.length = 0;
    stageConstructorThrows = false;
    jest.useFakeTimers();
  });

  afterEach(async () => {
    jest.useRealTimers();
    for (const { host, root } of mounted.splice(0)) {
      await act(async () => {
        root.unmount();
      });
      host.remove();
    }
  });

  const land = async (faces: number[]) => {
    await act(async () => {
      throwRoll(scripted(faces.length, 20, faces));
    });
    await act(async () => {
      stages[0]!.fireIdle();
    });
  };
  const tick = async (ms: number) => {
    await act(async () => {
      jest.advanceTimersByTime(ms);
    });
  };

  test("a toast holds while its dice are still tumbling, then leaves TOAST_MS after they stop", async () => {
    const { host } = await mountOverlay();
    await act(async () => {
      throwRoll(scripted(1, 20, [9]));
    });
    await tick(TOAST_MS * 3);
    expect(readouts(host)).toEqual(["d20 = 9"]);
    await act(async () => {
      stages[0]!.fireIdle();
    });
    await tick(TOAST_MS - 1);
    expect(readouts(host)).toEqual(["d20 = 9"]);
    await tick(1);
    expect(readouts(host)).toEqual([]);
  });

  test("a toast leaves TOAST_MS after its dice stop; a later tumble holds the whole stack, so a barrage leaves together", async () => {
    const { host } = await mountOverlay();
    await land([7]);
    await tick(TOAST_MS - 1);
    expect(readouts(host)).toEqual(["d20 = 7"]);
    await tick(1);
    expect(readouts(host)).toEqual([]);

    await land([3]);
    await tick(TOAST_MS - 1000);
    await land([12]);
    await tick(TOAST_MS - 1);
    expect(readouts(host)).toEqual(["d20 = 12", "d20 = 3"]);
    await tick(1);
    expect(readouts(host)).toEqual([]);
  });

  test("hovering the stack holds every toast; leaving starts the wait over", async () => {
    const { host } = await mountOverlay();
    await land([5]);
    const stack = host.querySelector(".lvtt-dice-readout")!;
    await act(async () => {
      stack.dispatchEvent(new MouseEvent("mouseover", { bubbles: true, relatedTarget: document.body }));
    });
    await tick(TOAST_MS * 3);
    expect(readouts(host)).toEqual(["d20 = 5"]);
    await act(async () => {
      stack.dispatchEvent(new MouseEvent("mouseout", { bubbles: true, relatedTarget: document.body }));
    });
    await tick(TOAST_MS - 1);
    expect(readouts(host)).toEqual(["d20 = 5"]);
    await tick(1);
    expect(readouts(host)).toEqual([]);
  });

  test("no more than three stack at once", async () => {
    const { host } = await mountOverlay();
    for (const face of [1, 2, 3, 4]) await land([face]);
    expect(readouts(host)).toEqual(["d20 = 4", "d20 = 3", "d20 = 2"]);
  });
});

// Only the registrar tears the realm down — if an earlier file owned it, it is still using it.
afterAll(async () => {
  if (REGISTERED_BY_THIS_FILE) await GlobalRegistrator.unregister();
});
