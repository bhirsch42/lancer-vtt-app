/**
 * `pixiTokenChrome` — the hex token's turn state and vitals trim, headless. The load-bearing
 * geometry: every mark stays inside the drawn extent, the footprint padded by `tokenOverflow` (the
 * glow is a light, not a mark), the peak mark hangs from the top peak, HP runs along the lower
 * edges, and `tokenChromeObstacle` reports only a Size 1 unit's status row.
 *
 * Cases with status letters or the overshield badge are left to the browser:
 * they draw `Text`, which needs a canvas context this headless adapter does not have. The ACTIVE
 * tag's text is set aside the same way before measuring; its plate bounds it.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Container, DOMAdapter, type Adapter } from "pixi.js";
import type { TokenChrome } from "../../lib/encounter/tokenChrome";
import { COS30, peakAnchor, tokenHex, tokenOverflow } from "./hexGeometry";
import { ACTIVE_BEACON_GAP, activeBeaconId, activeBeaconRadius, drawTokenChrome, drawTokenChromeUnder, heatGlow, hpGlow, peakMarkFor, tokenChromeObstacle } from "./pixiTokenChrome";

let previousAdapter: Adapter;
beforeAll(() => {
  previousAdapter = DOMAdapter.get();
  DOMAdapter.set({ ...previousAdapter, createCanvas: () => ({ getContext: () => null }) as never });
});
afterAll(() => DOMAdapter.set(previousAdapter));

const CELL = 40;
const BASE: TokenChrome = { state: "ready", activations: null, hp: 10, maxHp: 10, heat: null, structure: null, overshield: 0, statuses: [] };
const chrome = (over: Partial<TokenChrome> = {}): TokenChrome => ({ ...BASE, ...over });
/** Damaged and hot enough that both glows are on, with every trim drawn. */
const LOUD = chrome({ hp: 2, maxHp: 12, heat: { cur: 5, max: 6 }, structure: { cur: 2, max: 4 } });

function drawn(c: TokenChrome, side = CELL): Container {
  const container = new Container();
  drawTokenChromeUnder(container, c, { side, cell: CELL });
  drawTokenChrome(container, c, { side, cell: CELL, accent: ACCENT });
  return container;
}

const ACCENT = "#3ad2ff";

/** The drawing's bounds without its glows (and without the ACTIVE tag's text, which the headless adapter cannot measure). */
function markBounds(root: Container): { minX: number; minY: number; maxX: number; maxY: number } {
  for (const glow of [...root.getChildrenByLabel("glow", true), ...root.getChildrenByLabel("peak-glow", true)]) glow.removeFromParent();
  for (const text of root.getChildrenByLabel("active-tag-text", true)) text.removeFromParent();
  return root.getLocalBounds();
}

describe("tokenChromeObstacle", () => {
  test("a READY Size 1 unit with no statuses reports no obstacle: its hex's overflow is in the padded token rect", () => {
    expect(tokenChromeObstacle(chrome(), { side: CELL, cell: CELL })).toBeNull();
  });

  test("Size 1 status letters keep the row above the drawn hex's peak, centred", () => {
    const r = tokenChromeObstacle(chrome({ statuses: ["I", "S"] }), { side: CELL, cell: CELL })!;
    expect(r.x + r.w / 2).toBe(CELL / 2);
    expect(r.y + r.h).toBeLessThanOrEqual(-tokenOverflow(CELL, CELL).y);
    expect(r.w).toBe(2 * 9 + 2);
  });

  test("over the Size 1 cap of three, the row holds two letters and a +n box", () => {
    const r = tokenChromeObstacle(chrome({ state: null, statuses: ["I", "S", "J", "L", "X"] }), { side: CELL, cell: CELL })!;
    expect(r.w).toBe(3 * 9 + 2 * 2);
  });

  test("at Size 2+ no obstacle is reported, statuses included", () => {
    expect(tokenChromeObstacle(chrome({ statuses: ["I", "S"] }), { side: 3 * CELL, cell: CELL })).toBeNull();
  });
});

describe("drawTokenChrome — geometry", () => {
  test("every mark stays inside the drawn extent (the footprint padded by tokenOverflow) at Size 1-3, READY or ACTIVE", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      const o = tokenOverflow(side, CELL);
      for (const state of ["ready", "active"] as const) {
        const b = markBounds(drawn({ ...LOUD, state }, side));
        expect(b.minX).toBeGreaterThanOrEqual(-o.x - 1e-9);
        expect(b.minY).toBeGreaterThanOrEqual(-o.y - 1e-9);
        expect(b.maxX).toBeLessThanOrEqual(side + o.x + 1e-9);
        expect(b.maxY).toBeLessThanOrEqual(side + o.y + 1e-9);
      }
    }
  });

  test("the peak mark hangs centred from the top peak at every size, its top on the peak", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      const peak = peakAnchor(tokenHex(side, CELL));
      for (const state of ["ready", "on_deck", "activated"] as const) {
        const m = drawn(chrome({ state }), side).getChildByLabel("peak-mark", true)!.getLocalBounds();
        expect((m.minX + m.maxX) / 2).toBeCloseTo(side / 2);
        expect(m.minY).toBeGreaterThanOrEqual(peak.y - 1e-9);
        expect(m.minY).toBeLessThan(peak.y + 1.5);
      }
    }
  });

  test("READY and ON DECK wear the chevron, glowing only on their side's pick; ACTIVATED a check and no glow", () => {
    expect(peakMarkFor(chrome({ state: "ready" }))).toEqual({ kind: "chevron", glow: true });
    expect(peakMarkFor(chrome({ state: "on_deck" }))).toEqual({ kind: "chevron", glow: false });
    expect(peakMarkFor(chrome({ state: "activated" }))).toEqual({ kind: "check" });
    expect(drawn(chrome({ state: "ready" })).getChildByLabel("peak-glow", true)).not.toBeNull();
    expect(drawn(chrome({ state: "on_deck" })).getChildByLabel("peak-glow", true)).toBeNull();
    expect(drawn(chrome({ state: "activated" })).getChildByLabel("peak-glow", true)).toBeNull();
  });

  test("a multi-activation unit with turns left wears pips for them, whatever its state; spent out, a check", () => {
    expect(peakMarkFor(chrome({ state: "ready", activations: { used: 0, max: 2 } }))).toEqual({ kind: "pips", remaining: 2, max: 2, glow: true });
    expect(peakMarkFor(chrome({ state: "activated", activations: { used: 1, max: 2 } }))).toEqual({ kind: "pips", remaining: 1, max: 2, glow: false });
    expect(peakMarkFor(chrome({ state: "activated", activations: { used: 2, max: 2 } }))).toEqual({ kind: "check" });
    // Pips are wider than the chevron and still centred.
    const pips = drawn(chrome({ activations: { used: 1, max: 3 } }), 2 * CELL).getChildByLabel("peak-mark", true)!.getLocalBounds();
    expect((pips.minX + pips.maxX) / 2).toBeCloseTo(CELL);
    expect(pips.maxX - pips.minX).toBeGreaterThan(3 * 7);
  });

  test("ACTIVE wears the frame and no peak mark: turn-presence's ACTIVE tag owns the peak", () => {
    expect(peakMarkFor(chrome({ state: "active" }))).toBeNull();
    expect(drawn(chrome({ state: "active" })).getChildByLabel("peak-mark", true)).toBeNull();
  });


  test("ACTIVE carries a tag hanging from the top peak, inside the padded token rect, so the label solver has nothing new to avoid", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      const tag = drawn(chrome({ state: "active" }), side).getChildByLabel("active-tag", true)!;
      const b = markBounds(tag);
      const peak = peakAnchor(tokenHex(side, CELL));
      expect((b.minX + b.maxX) / 2).toBeCloseTo(peak.x);
      // Its top edge sits on the vertex (within the stroke's bounds padding).
      expect(Math.abs(b.minY - peak.y)).toBeLessThan(1);
      expect(b.minY).toBeGreaterThanOrEqual(-tokenOverflow(side, CELL).y - 1e-9);
      expect(b.maxX - b.minX).toBeLessThan(side);
      expect(tokenChromeObstacle(chrome({ state: "active" }), { side, cell: CELL })).toBeNull();
    }
    expect(drawn(chrome()).getChildByLabel("active-tag", true)).toBeNull();
  });

  test("HP runs along the two lower edges: the bottom half, reaching the hex's bottom point past the footprint", () => {
    for (const side of [CELL, 2 * CELL]) {
      const hp = drawn(chrome(), side).getChildByLabel("trim-hp", true)!.getLocalBounds();
      const h = tokenHex(side, CELL);
      expect(hp.minY).toBeGreaterThan(side / 2);
      expect(hp.maxY).toBeGreaterThan(h.c + h.trimOut - 0.01);
      expect(hp.maxY).toBeLessThanOrEqual(side + tokenOverflow(side, CELL).y + 1e-9);
      expect((hp.minX + hp.maxX) / 2).toBeCloseTo(side / 2);
    }
  });

  test("a black separator sits on the corner bisector where HP meets heat and structure, at Size 1 and Size 2+", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      const h = tokenHex(side, CELL);
      // Empty heat and full structure still count as drawn tracks.
      const seps = drawn(chrome({ heat: { cur: 0, max: 6 }, structure: { cur: 4, max: 4 } }), side).getChildrenByLabel("trim-sep", true);
      expect(seps).toHaveLength(2);
      const angles = seps.map((g) => {
        const b = g.getLocalBounds();
        const mid = { x: (b.minX + b.maxX) / 2, y: (b.minY + b.maxY) / 2 };
        // The midpoint lies between the trim's inner and outer radius along the bisector.
        const r = Math.hypot(mid.x - h.c, mid.y - h.c);
        expect(r).toBeGreaterThan(h.trimIn - 1);
        expect(r).toBeLessThan(h.trimOut + 1);
        return (Math.atan2(mid.y - h.c, mid.x - h.c) * 180) / Math.PI;
      });
      // Lower-right corner at 30°, lower-left at 150°: the bisectors of the two lower corners.
      expect(angles.map((a) => Math.round(a)).sort((x, y) => x - y)).toEqual([30, 150]);
    }
  });

  test("no separator where a track is not drawn", () => {
    expect(drawn(chrome({ heat: null, structure: null })).getChildrenByLabel("trim-sep", true)).toHaveLength(0);
    expect(drawn(chrome({ heat: { cur: 0, max: 6 }, structure: null })).getChildrenByLabel("trim-sep", true)).toHaveLength(1);
  });

  test("heat runs up the right edge and structure down the left", () => {
    const root = drawn(LOUD);
    const heat = root.getChildByLabel("trim-heat", true)!.getLocalBounds();
    const structure = root.getChildByLabel("trim-structure", true)!.getLocalBounds();
    expect(heat.minX).toBeGreaterThan(CELL / 2);
    expect(structure.maxX).toBeLessThan(CELL / 2);
  });
});

describe("drawTokenChrome — what draws", () => {
  test("a masked hostile (hp null) draws no HP trim", () => {
    expect(drawn(chrome({ state: null })).getChildByLabel("trim-hp", true)).not.toBeNull();
    expect(drawn(chrome({ state: null, hp: null, maxHp: null })).children).toHaveLength(0);
  });

  test("structure and the heat track show at full structure and zero heat", () => {
    const root = drawn(chrome({ heat: { cur: 0, max: 6 }, structure: { cur: 4, max: 4 } }));
    expect(root.getChildByLabel("trim-structure", true)).not.toBeNull();
    expect(root.getChildByLabel("trim-heat", true)).not.toBeNull();
  });

  test("a healthy, cool unit has no glow; a damaged, hot one glows on both tracks", () => {
    expect(drawn(chrome({ hp: 7, maxHp: 12, heat: { cur: 2, max: 6 } })).getChildrenByLabel("glow", true)).toHaveLength(0);
    expect(drawn(LOUD).getChildrenByLabel("glow", true)).toHaveLength(2);
  });
});

describe("the gated glow ramp (developer, 2026-09-29)", () => {
  test("HP: dark above half, on at half, full at 1 HP — the page v3 ladder points", () => {
    expect(hpGlow(12, 12)).toBe(0);
    expect(hpGlow(9, 12)).toBe(0);
    expect(hpGlow(6, 12)).toBeCloseTo(0.2);
    expect(hpGlow(3, 12)).toBeCloseTo(0.2 + 0.8 * (3 / 5));
    expect(hpGlow(1, 12)).toBe(1);
    expect(hpGlow(0, 12)).toBe(1);
  });

  test("heat: dark below the Danger Zone, on at it, full at the cap", () => {
    expect(heatGlow({ cur: 0, max: 6 })).toBe(0);
    expect(heatGlow({ cur: 2, max: 6 })).toBe(0);
    expect(heatGlow({ cur: 3, max: 6 })).toBeCloseTo(0.2);
    expect(heatGlow({ cur: 4, max: 6 })).toBeCloseTo(0.2 + 0.8 / 3);
    expect(heatGlow({ cur: 6, max: 6 })).toBe(1);
  });

  test("a tiny track has no ramp to climb: at the gate it is already full", () => {
    expect(hpGlow(1, 2)).toBe(1);
  });
});

describe("the active beacon (turn-presence Decision 1 C)", () => {
  test("rings exactly the token whose chrome reads ACTIVE, and none between turns", () => {
    const ready = chrome();
    const active = chrome({ state: "active" });
    expect(activeBeaconId([["a", ready], ["b", undefined], ["c", active], ["d", chrome({ state: "activated" })]])).toBe("c");
    expect(activeBeaconId([["a", ready], ["b", chrome({ state: "on_deck" })]])).toBeNull();
  });

  test("sits the gap outside the ACTIVE frame's outer edge", () => {
    for (const side of [CELL, 2 * CELL, 3 * CELL]) {
      // A pointy-top hex's left and right sides are flat, so half the frame's width is its outer edge's distance from centre.
      const f = drawn(chrome({ state: "active" }), side).getChildByLabel("active-frame", true)!.getLocalBounds();
      const beaconFlat = activeBeaconRadius({ side, cell: CELL }) * COS30;
      // Pixi pads a stroke's bounds by up to half its width over cos 30°, so the read is ~0.2 px generous.
      expect(Math.abs(beaconFlat - (f.maxX - f.minX) / 2 - ACTIVE_BEACON_GAP)).toBeLessThan(0.25);
    }
  });
});
