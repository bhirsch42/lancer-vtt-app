/**
 * The board's asset layer (`projects/map-assets.md` 3.3): sprites added, restyled and removed as
 * the encounter changes, one texture per look, and the follow that carries a sprite with its token.
 * Textures come from a fake texturer, so nothing paints; the texture cache is what's counted.
 */
import { describe, expect, test } from "bun:test";
import { Container, Sprite, Texture, TextureSource } from "pixi.js";
import type { Combatant } from "@lancer-vtt/domain";
import { CELL } from "../combatCells";
import { ASSET_MARGIN } from "./assetArt";
import { type AssetTexturer, createAssetLayer } from "./assetLayer";
import { type AssetLook, assetLookKey, placedAssets } from "./assetLook";
import { assetCombatants } from "./fixtures/assets";

async function layer() {
  const container = new Container();
  const painted: string[] = [];
  const texturer: AssetTexturer = (look: AssetLook) => {
    painted.push(assetLookKey(look));
    return new Texture({ source: new TextureSource({ width: 8, height: 8 }) });
  };
  const l = createAssetLayer({ container, texturer: async () => texturer });
  await Promise.resolve();
  await Promise.resolve();
  const spriteOf = (id: string) => {
    const child = container.children[l.drawn().indexOf(id)];
    return child instanceof Sprite ? child : undefined;
  };
  return { l, container, painted, spriteOf };
}

const tree = (id: string, at: [number, number], hp?: number): Combatant[] => assetCombatants({ assetId: "scale-tree", id, at, hp });

describe("asset layer", () => {
  test("adds a sprite per placed asset at its footprint corner, less the shadow margin", async () => {
    const { l, spriteOf } = await layer();
    l.set(placedAssets(tree("t", [5, 1])));
    expect(l.drawn()).toEqual(["t"]);
    expect(spriteOf("t")!.position).toMatchObject({ x: 4 * CELL - ASSET_MARGIN, y: 0 * CELL - ASSET_MARGIN });
  });

  test("a set before the art loads is drawn once it lands", async () => {
    const container = new Container();
    let land!: (t: AssetTexturer) => void;
    const l = createAssetLayer({ container, texturer: () => new Promise((r) => (land = r)) });
    l.set(placedAssets(tree("t", [5, 1])));
    expect(l.drawn()).toEqual([]);
    land(() => new Texture({ source: new TextureSource({ width: 8, height: 8 }) }));
    await Promise.resolve();
    await Promise.resolve();
    expect(l.drawn()).toEqual(["t"]);
  });

  test("dropping to half HP swaps the same sprite to the damaged texture", async () => {
    const { l, spriteOf, painted } = await layer();
    l.set(placedAssets(tree("t", [5, 1])));
    const sprite = spriteOf("t")!;
    const before = sprite.texture;
    l.set(placedAssets(tree("t", [5, 1], 15)));
    expect(spriteOf("t")).toBe(sprite);
    expect(sprite.texture).not.toBe(before);
    expect(painted.map((k) => k.split("|")[2])).toEqual(["intact", "damaged"]);
  });

  test("an unchanged look repaints nothing", async () => {
    const { l, painted } = await layer();
    l.set(placedAssets(tree("t", [5, 1])));
    l.set(placedAssets(tree("t", [5, 1], 29)));
    expect(painted).toHaveLength(1);
  });

  test("an asset that leaves the list (destroyed, so unplaced) loses its sprite", async () => {
    const { l, container } = await layer();
    l.set(placedAssets([...tree("a", [1, 1]), ...tree("b", [8, 1])]));
    expect(l.drawn()).toEqual(["a", "b"]);
    l.set(placedAssets(tree("b", [8, 1])));
    expect(l.drawn()).toEqual(["b"]);
    expect(container.children).toHaveLength(1);
  });

  test("two assets with one look share one painted texture", async () => {
    const { l, painted } = await layer();
    // Ids chosen to fold to the same variant seed.
    const looks = placedAssets([...tree("a", [1, 1]), ...tree("b", [8, 1])]);
    const b = { ...looks[1]!, look: { ...looks[1]!.look, seed: looks[0]!.look.seed } };
    l.set([looks[0]!, b]);
    expect(painted).toHaveLength(1);
  });

  test("the list order is the draw order", async () => {
    const { l } = await layer();
    const [a, b] = placedAssets([...tree("a", [1, 1]), ...tree("b", [8, 1])]);
    l.set([a!, b!]);
    l.set([b!, a!]);
    expect(l.drawn()).toEqual(["b", "a"]);
  });

  test("a refresh from the texturer (the tree sprites landing) gives every sprite a new texture", async () => {
    const container = new Container();
    let refresh!: () => void;
    const painted: string[] = [];
    const l = createAssetLayer({
      container,
      texturer: async (r) => {
        refresh = r;
        return (look) => {
          painted.push(assetLookKey(look));
          return new Texture({ source: new TextureSource({ width: 8, height: 8 }) });
        };
      },
    });
    await Promise.resolve();
    await Promise.resolve();
    l.set(placedAssets(tree("t", [5, 1])));
    const sprite = container.children[0] as Sprite;
    const before = sprite.texture;
    refresh();
    expect(container.children[0]).toBe(sprite);
    expect(sprite.texture).not.toBe(before);
    expect(before.destroyed).toBe(true);
    expect(painted).toHaveLength(2);
  });

  test("follow carries the sprite to its token's live position and opacity", async () => {
    const { l, spriteOf } = await layer();
    l.set(placedAssets(tree("t", [5, 1])));
    l.follow("t", { x: 200, y: 120, alpha: 0.3 });
    expect(spriteOf("t")!.position).toMatchObject({ x: 200 - ASSET_MARGIN, y: 120 - ASSET_MARGIN });
    expect(spriteOf("t")!.alpha).toBe(0.3);
    l.follow("nobody", { x: 0, y: 0, alpha: 1 });
  });
});
