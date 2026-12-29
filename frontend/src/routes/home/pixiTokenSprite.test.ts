/**
 * `drawTokenSprite` — the board token's image path, headless. Textures come from an injected fake
 * `TokenTextureSource`, so each test controls exactly when (and whether) an image "decodes".
 *
 * Pixi builds its blur filter's shader program at construction and probes a WebGL context for
 * precision while doing it; `DOMAdapter` is swapped for a stub whose canvas has no context, which
 * Pixi handles (it falls back to `mediump`). Nothing here renders.
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { Container, DOMAdapter, Sprite, Texture, TextureSource, type Adapter } from "pixi.js";
import type { Combatant } from "@lancer-vtt/domain";
import { tokenImageFor, type TokenImage, type TokenImageCtx } from "../../lib/tokenArt";
import { tokenHex, tokenOverflow } from "./hexGeometry";
import { drawTokenSprite, type TokenSpriteSpec, type TokenTextureSource } from "./pixiTokenSprite";

let previousAdapter: Adapter;
beforeAll(() => {
  previousAdapter = DOMAdapter.get();
  DOMAdapter.set({ ...previousAdapter, createCanvas: () => ({ getContext: () => null }) as never });
});
afterAll(() => DOMAdapter.set(previousAdapter));

const CHASSIS: TokenImage = { kind: "chassis", tier: "chassis-token", url: "/tokens/mf_vlad.png", framed: true };
const GENERIC: TokenImage = { kind: "generic", tier: "generic", url: null, framed: false };

function spec(image: TokenImage, over: Partial<TokenSpriteSpec> = {}): TokenSpriteSpec {
  return { side: 40, image, accent: "#5fe3ff", fill: "rgba(95, 227, 255, 0.16)", selected: false, mine: false, destroyed: false, hidden: false, concealed: false, openDoor: false, ...over };
}

function texture(): Texture {
  return new Texture({ source: new TextureSource({ width: 800, height: 800 }) });
}

/** A source whose load stays pending until the test settles it. */
function deferredSource(): { source: TokenTextureSource; requested: string[]; resolve: (t: Texture) => void; reject: () => void } {
  const requested: string[] = [];
  let settle: { resolve: (t: Texture) => void; reject: (e: unknown) => void } | undefined;
  const source: TokenTextureSource = {
    peek: () => undefined,
    load: (url) => {
      requested.push(url);
      return new Promise<Texture>((resolve, reject) => {
        settle = { resolve, reject };
      });
    },
  };
  return { source, requested, resolve: (t) => settle!.resolve(t), reject: () => settle!.reject(new Error("404")) };
}

function sprites(root: Container): Sprite[] {
  const out: Sprite[] = [];
  const walk = (c: Container): void => {
    for (const child of c.children) {
      if (child instanceof Sprite) out.push(child);
      walk(child);
    }
  };
  walk(root);
  return out;
}

/** The fallback face is the child right after the backing hex (glow, backing, fallback, art, ring). */
function fallbackOf(root: Container): Container {
  return root.children[2]!;
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

describe("drawTokenSprite — loading", () => {
  test("the fallback draws at once; the sprite replaces it only when the image arrives", async () => {
    const d = deferredSource();
    const root = new Container();
    const state = drawTokenSprite(root, spec(CHASSIS), d.source);

    expect(d.requested).toEqual(["/tokens/mf_vlad.png"]);
    expect(sprites(root)).toHaveLength(0);
    expect(fallbackOf(root).visible).toBe(true);
    expect(state).toEqual({ tier: "chassis-token", url: "/tokens/mf_vlad.png", loaded: false });

    const tex = texture();
    d.resolve(tex);
    await tick();

    const [sprite] = sprites(root);
    // Boolean comparisons only: a failing matcher on a Pixi object would serialize its whole graph.
    expect(sprite !== undefined).toBe(true);
    // Its own Texture over the cached source, so tearing the board down can't kill the cache entry.
    expect(sprite!.texture === tex).toBe(false);
    expect(sprite!.texture.source === tex.source).toBe(true);
    expect(sprite!.mask !== null).toBe(true);
    expect(fallbackOf(root).visible).toBe(false);
    expect(state.loaded).toBe(true);
  });

  test("an image already in the cache draws in the same pass, with no load", () => {
    const tex = texture();
    const loads: string[] = [];
    const root = new Container();
    const state = drawTokenSprite(root, spec(CHASSIS), { peek: (url) => (url === CHASSIS.url ? tex : undefined), load: async (url) => (loads.push(url), tex) });
    expect(loads).toEqual([]);
    expect(sprites(root)).toHaveLength(1);
    expect(state.loaded).toBe(true);
  });

  test("a failed load leaves the fallback on screen", async () => {
    const d = deferredSource();
    const root = new Container();
    const state = drawTokenSprite(root, spec(CHASSIS), d.source);
    d.reject();
    await tick();
    expect(sprites(root)).toHaveLength(0);
    expect(fallbackOf(root).visible).toBe(true);
    expect(state.loaded).toBe(false);
  });

  test("a token rebuilt before its image arrives never gets the stale sprite", async () => {
    const d = deferredSource();
    const root = new Container();
    const state = drawTokenSprite(root, spec(CHASSIS), d.source);
    for (const child of [...root.children]) child.destroy({ children: true });
    d.resolve(texture());
    await tick();
    expect(sprites(root)).toHaveLength(0);
    expect(state.loaded).toBe(false);
  });

  test("a generic ring requests nothing", () => {
    const d = deferredSource();
    const root = new Container();
    const state = drawTokenSprite(root, spec(GENERIC), d.source);
    expect(d.requested).toEqual([]);
    expect(sprites(root)).toHaveLength(0);
    expect(state).toEqual({ tier: "generic", url: null, loaded: false });
  });
});

describe("drawTokenSprite — the RAW Hidden holo ghost (decisions/0188)", () => {
  const cached: TokenTextureSource = { peek: () => texture(), load: async () => texture() };

  test("a Hidden token tints its art, lays scanlines over the disc, and stays at full opacity", () => {
    const root = new Container();
    drawTokenSprite(root, spec(CHASSIS, { hidden: true }), cached);
    expect(root.getChildByLabel("holo-ghost", true)).not.toBeNull();
    const art = sprites(root)[0]!.parent!;
    expect(art.filters).toHaveLength(2);
    expect(art.alpha).toBeLessThan(1);
    expect(root.alpha).toBe(1);
  });

  test("a plain token draws none of it", () => {
    const root = new Container();
    drawTokenSprite(root, spec(CHASSIS), cached);
    expect(root.getChildByLabel("holo-ghost", true)).toBeNull();
    expect(sprites(root)[0]!.parent!.filters ?? []).toHaveLength(0);
  });
});

describe("drawTokenSprite — geometry", () => {
  test("ring, mine ring and state marks all stay inside the drawn extent the label solver pads the token rect to", () => {
    for (const side of [40, 80]) {
      const root = new Container();
      drawTokenSprite(root, spec(CHASSIS, { side, selected: true, mine: true, hidden: true, concealed: true, openDoor: true }), { peek: () => texture(), load: async () => texture() });
      const b = root.getLocalBounds();
      const o = tokenOverflow(side, 40);
      expect(b.minX).toBeGreaterThanOrEqual(-o.x - 1e-9);
      expect(b.minY).toBeGreaterThanOrEqual(-o.y - 1e-9);
      expect(b.maxX).toBeLessThanOrEqual(side + o.x + 1e-9);
      expect(b.maxY).toBeLessThanOrEqual(side + o.y + 1e-9);
    }
  });
});

describe("drawTokenSprite — the hex silhouette (projects/hex-tokens.md)", () => {
  test("the backing is a pointy-top hex: 1/cos 30° taller than wide, centred in the footprint", () => {
    for (const side of [40, 80, 120]) {
      const root = new Container();
      drawTokenSprite(root, spec(GENERIC, { side }));
      const b = root.children[1]!.getLocalBounds();
      expect((b.maxY - b.minY) / (b.maxX - b.minX)).toBeCloseTo(1 / Math.cos(Math.PI / 6));
      expect((b.minX + b.maxX) / 2).toBeCloseTo(side / 2);
      expect((b.minY + b.maxY) / 2).toBeCloseTo(side / 2);
    }
  });

  test("the hex leaves the trim band free: its fill stays inside the ring's outer edge", () => {
    for (const side of [40, 80]) {
      const root = new Container();
      drawTokenSprite(root, spec(GENERIC, { side, selected: true }));
      const b = root.children[1]!.getLocalBounds();
      const hex = tokenHex(side, 40);
      expect(side / 2 - b.minY).toBeLessThan(hex.ringOuter);
      expect(b.maxY - side / 2).toBeLessThan(hex.ringOuter);
    }
  });
});

describe("the board path: resolver → sprite", () => {
  const vlad: Combatant = {
    id: "m",
    kind: "mech",
    name: "Vlad",
    sourceRef: "mf_vlad",
    base: { maxHp: 10, armor: 0, evasion: 8, edef: 8, speed: 4, size: 1, attackBonus: 0, weapons: [], allegiance: "npc" },
    current: { hp: 10, heat: 0 },
    statuses: [],
  };
  const ctx = (masked: boolean): TokenImageCtx => ({ pilots: undefined, isMasked: () => masked });

  test("the texture the sprite requests is the URL tokenImageFor resolved", () => {
    const d = deferredSource();
    drawTokenSprite(new Container(), spec(tokenImageFor(vlad, ctx(false))), d.source);
    expect(d.requested).toEqual(["/tokens/mf_vlad.png"]);
  });

  test("a masked hostile requests no texture at all", () => {
    const d = deferredSource();
    drawTokenSprite(new Container(), spec(tokenImageFor(vlad, ctx(true))), d.source);
    expect(d.requested).toEqual([]);
  });
});
