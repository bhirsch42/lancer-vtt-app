import { describe, expect, test } from "bun:test";
import {
  IDLE_YAW,
  PITCH_LIMIT,
  REORIENT_DURATION,
  REST_PITCH,
  SETTLE_BEAT,
  STOP_DURATION,
  WAKE_DURATION,
  atRest,
  drag,
  grab,
  needsFullRate,
  release,
  restingSpin,
  stepSpin,
  type Spin,
  type SpinMode,
} from "./spin";

const STEP = 1 / 60;
const run = (s: Spin, seconds: number, mode: SpinMode) => {
  for (let t = 0; t < seconds - 1e-9; t += STEP) s = stepSpin(s, STEP, mode);
  return s;
};
/** Step until `until` holds, returning the state and the seconds it took. */
const runUntil = (s: Spin, mode: SpinMode, until: (s: Spin) => boolean) => {
  let t = 0;
  while (!until(s) && t < 60) {
    s = stepSpin(s, STEP, mode);
    t += STEP;
  }
  return { s, t };
};
const flung = () => {
  let s = grab(restingSpin());
  for (let i = 0; i < 5; i++) s = drag(s, { dx: 40, dy: 12, dt: 1 / 60, radius: 500 });
  return release(s);
};

describe("backdrop spin", () => {
  test("in play, untouched, it holds the idle spin and never rests", () => {
    const s = run(restingSpin(), 20, "play");
    expect(s.phase).toBe("spin");
    expect(s.vYaw).toBe(IDLE_YAW);
    expect(s.timeScale).toBe(1);
    expect(s.yaw).toBeGreaterThan(IDLE_YAW * 19);
  });

  test("in pause, on load the planet is alive, then glides to a stop and rests", () => {
    const start = restingSpin();
    expect(start.phase).toBe("beat");
    const alive = run(start, 0.5, "pause");
    expect(alive.yaw).toBeGreaterThan(0);
    // Already at the rest angle, so after the beat it goes straight to the stop.
    const { s, t } = runUntil(start, "pause", atRest);
    expect(atRest(s)).toBe(true);
    expect(s.timeScale).toBe(0);
    expect(t).toBeCloseTo(SETTLE_BEAT + STOP_DURATION, 1);
    expect(stepSpin(s, 1, "pause")).toEqual(s);
  });

  test("after a fling the sequence runs in order: beat, reorient, stop, rest", () => {
    const seen: string[] = [];
    let s = flung();
    let reorientedAt: { pitch: number; vYaw: number } | null = null;
    for (let t = 0; t < 20 && !atRest(s); t += STEP) {
      const next = stepSpin(s, STEP, "pause");
      if (next.phase !== s.phase) seen.push(next.phase);
      if (s.phase === "reorient" && next.phase === "stop") reorientedAt = { pitch: next.pitch, vYaw: next.vYaw };
      // The clock only slows once the reorient is done.
      if (next.phase !== "stop" && next.phase !== "rest") expect(next.timeScale).toBe(1);
      s = next;
    }
    expect(seen).toEqual(["reorient", "stop", "rest"]);
    expect(reorientedAt).toEqual({ pitch: REST_PITCH, vYaw: IDLE_YAW });
  });

  test("the beat keeps the fling coasting; the reorient eases pitch home without a jump", () => {
    const s = flung();
    const beat = run(s, SETTLE_BEAT / 2, "pause");
    expect(beat.phase).toBe("beat");
    expect(beat.yaw).toBeGreaterThan(s.yaw);
    expect(beat.vYaw).toBeGreaterThan(IDLE_YAW);
    let prev = run(s, SETTLE_BEAT, "pause");
    expect(prev.phase).toBe("reorient");
    // The hand-off keeps the fling's pitch velocity: no lurch as the reorient takes over.
    const handoff = stepSpin(prev, STEP, "pause");
    expect(handoff.vPitch).toBeCloseTo(prev.from.vPitch, 1);
    let maxStep = 0;
    let maxDv = 0;
    const late: number[] = [];
    for (let t = 0; t < REORIENT_DURATION; t += STEP) {
      const next = stepSpin(prev, STEP, "pause");
      maxStep = Math.max(maxStep, Math.abs(next.pitch - prev.pitch));
      if (next.phase === "reorient") maxDv = Math.max(maxDv, Math.abs(next.vPitch - prev.vPitch));
      if (next.phase === "reorient" && next.t > REORIENT_DURATION - 0.1) late.push(Math.abs(next.vPitch));
      prev = next;
    }
    // Never faster than the fling it took over from or the ease's own peak (15/8 of the mean rate).
    const easePeak = ((15 / 8) * Math.abs(REST_PITCH - handoff.from.pitch)) / REORIENT_DURATION;
    expect(maxStep).toBeLessThanOrEqual((Math.abs(handoff.from.vPitch) + easePeak) * STEP + 0.0005);
    expect(maxDv).toBeLessThan(0.05);
    // A gentle landing: over the last tenth of a second, under a tenth of the ease's peak rate.
    const peak = ((15 / 8) * Math.abs(REST_PITCH - handoff.from.pitch)) / REORIENT_DURATION;
    expect(Math.max(...late)).toBeLessThan(peak / 10);
    expect(prev.pitch).toBe(REST_PITCH);
  });

  test("the reorient takes REORIENT_DURATION, about three seconds", () => {
    expect(REORIENT_DURATION).toBeGreaterThanOrEqual(2.5);
    const { t: toReorient, s: start } = runUntil(flung(), "pause", (x) => x.phase === "reorient");
    const { t } = runUntil(start, "pause", (x) => x.phase !== "reorient");
    expect(toReorient).toBeCloseTo(SETTLE_BEAT, 1);
    expect(t).toBeCloseTo(REORIENT_DURATION, 1);
  });

  test("the stop is a glide: the clock eases down rather than snapping", () => {
    let s = run(restingSpin(), SETTLE_BEAT + STEP, "pause");
    expect(s.phase).toBe("stop");
    const scales: number[] = [];
    while (!atRest(s)) {
      s = stepSpin(s, STEP, "pause");
      scales.push(s.timeScale);
    }
    for (let i = 1; i < scales.length; i++) expect(scales[i]!).toBeLessThanOrEqual(scales[i - 1]!);
    expect(Math.max(...scales.slice(1).map((v, i) => scales[i]! - v))).toBeLessThan(0.02);
  });

  test("a grab at any step cancels the sequence and wakes the clock; release starts it over", () => {
    for (const at of [0.5, SETTLE_BEAT + 0.5, SETTLE_BEAT + STOP_DURATION / 2, 30]) {
      const before = run(restingSpin(), at, "pause");
      let s = grab(before);
      expect(s.phase).toBe("drag");
      s = run(s, WAKE_DURATION, "pause");
      expect(s.timeScale).toBe(1);
      s = release(s);
      expect(s.phase).toBe("beat");
      expect(atRest(run(s, SETTLE_BEAT + REORIENT_DURATION + STOP_DURATION + 0.1, "pause"))).toBe(true);
    }
  });

  test("a drag turns the planet with the pointer; nothing moves on its own while held", () => {
    let s = grab(restingSpin());
    s = drag(s, { dx: 100, dy: 0, dt: 1 / 60, radius: 500 });
    expect(s.yaw).toBeCloseTo(0.2, 5);
    const held = stepSpin(s, 1, "play");
    expect([held.yaw, held.pitch]).toEqual([s.yaw, s.pitch]);
  });

  test("play wakes a resting planet; pause from the spin glides straight to a stop", () => {
    const rested = runUntil(restingSpin(), "pause", atRest).s;
    const woken = run(rested, WAKE_DURATION / 2, "play");
    expect(woken.phase).toBe("spin");
    expect(woken.timeScale).toBeGreaterThan(0);
    expect(woken.timeScale).toBeLessThan(1);
    expect(run(woken, WAKE_DURATION, "play").timeScale).toBe(1);
    const spinning = run(restingSpin(), 5, "play");
    expect(stepSpin(spinning, STEP, "pause").phase).toBe("stop");
  });

  test("full rate only for a drag, a coasting fling and the reorient", () => {
    expect(needsFullRate(grab(restingSpin()))).toBe(true);
    expect(needsFullRate(flung())).toBe(true);
    expect(needsFullRate(restingSpin())).toBe(false);
    expect(needsFullRate(run(restingSpin(), 5, "play"))).toBe(false);
    expect(needsFullRate(run(flung(), SETTLE_BEAT + 0.1, "pause"))).toBe(true);
  });

  test("pitch is clamped, both while dragging and under a fling", () => {
    let s = grab(restingSpin());
    s = drag(s, { dx: 0, dy: 5000, dt: 1 / 60, radius: 500 });
    expect(s.pitch).toBe(PITCH_LIMIT);
    s = drag(grab(restingSpin()), { dx: 0, dy: 200, dt: 1 / 240, radius: 500 });
    s = release(s);
    for (let t = 0; t < 6; t += STEP) {
      s = stepSpin(s, STEP, "pause");
      expect(Math.abs(s.pitch)).toBeLessThanOrEqual(PITCH_LIMIT);
    }
  });
});
